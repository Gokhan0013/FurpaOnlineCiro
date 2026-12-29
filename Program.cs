using System.Security.Claims;
using System.Text.Json;
using System.Threading.RateLimiting;
using FurpaOnline.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.RateLimiting;

var builder = WebApplication.CreateBuilder(args);
builder.Configuration.AddJsonFile("appsettings.Local.json", optional: true, reloadOnChange: true);

builder.Services.Configure<FurpaOptions>(builder.Configuration.GetSection("FurpaOnline"));
builder.Services.AddSingleton<RegionCatalog>();
builder.Services.AddSingleton<ShopigoRepository>();
builder.Services.AddSingleton<FurpaRepository>();
builder.Services.AddSingleton<LiveState>();
builder.Services.AddSingleton<SseHub>();
builder.Services.AddSingleton<HistoryService>();
builder.Services.AddSingleton<WeatherService>();
builder.Services.AddSingleton<ReportService>();
builder.Services.AddSingleton<MarketService>();
builder.Services.AddSingleton<BulkSalesService>();
builder.Services.AddSingleton<ProductService>();
builder.Services.AddSingleton<TtsService>();
builder.Services.AddSingleton<AiAssistantService>();
builder.Services.AddHostedService<LivePoller>();

// Sunucu tarafı imzalı HttpOnly oturum çerezi
builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(opt =>
    {
        opt.Cookie.Name = "FurpaOnline.Auth";
        opt.Cookie.Path = "/";
        opt.Cookie.IsEssential = true;
        opt.Cookie.HttpOnly = true;
        opt.Cookie.SameSite = SameSiteMode.Lax;
        opt.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
        opt.SlidingExpiration = true;
        opt.ExpireTimeSpan = TimeSpan.FromHours(12);
        opt.Events.OnRedirectToLogin = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            ctx.Response.ContentType = "application/json; charset=utf-8";
            return ctx.Response.WriteAsync("{\"error\":\"Oturum gerekli.\"}");
        };
        opt.Events.OnRedirectToAccessDenied = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            ctx.Response.ContentType = "application/json; charset=utf-8";
            return ctx.Response.WriteAsync("{\"error\":\"Yetkisiz erişim.\"}");
        };
    });
builder.Services.AddAuthorization();

// Brute-force ve API kota koruması (IP bazlı hız sınırı)
static string ClientIp(HttpContext ctx) =>
    ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown";

builder.Services.AddRateLimiter(opt =>
{
    opt.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    opt.OnRejected = async (context, token) =>
    {
        context.HttpContext.Response.ContentType = "application/json; charset=utf-8";
        await context.HttpContext.Response.WriteAsync("{\"error\":\"Çok fazla istek gönderildi, lütfen kısa süre sonra tekrar deneyin.\"}", token);
    };
    opt.AddPolicy("login", ctx => RateLimitPartition.GetFixedWindowLimiter(ClientIp(ctx), _ => new FixedWindowRateLimiterOptions
    {
        PermitLimit = 10,
        Window = TimeSpan.FromMinutes(1),
        QueueLimit = 0
    }));
    opt.AddPolicy("ai", ctx => RateLimitPartition.GetFixedWindowLimiter(ClientIp(ctx), _ => new FixedWindowRateLimiterOptions
    {
        PermitLimit = 20,
        Window = TimeSpan.FromMinutes(1),
        QueueLimit = 0
    }));
    opt.AddPolicy("tts", ctx => RateLimitPartition.GetFixedWindowLimiter(ClientIp(ctx), _ => new FixedWindowRateLimiterOptions
    {
        PermitLimit = 60,
        Window = TimeSpan.FromMinutes(1),
        QueueLimit = 0
    }));
});

var app = builder.Build();

// Güvenlik başlıkları
app.Use(async (ctx, next) =>
{
    ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
    ctx.Response.Headers["X-Frame-Options"] = "SAMEORIGIN";
    ctx.Response.Headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
    ctx.Response.Headers["Permissions-Policy"] = "camera=(), geolocation=()";
    if (ctx.Request.IsHttps)
        ctx.Response.Headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
    await next();
});

app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = ctx =>
    {
        ctx.Context.Response.Headers.CacheControl = "no-store, no-cache, must-revalidate";
        ctx.Context.Response.Headers.Pragma = "no-cache";
        ctx.Context.Response.Headers.Expires = "0";
    }
});

app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();

// Sağlık kontrolü (minimum bilgi)
app.MapGet("/api/health", (HttpContext ctx) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    return Results.Ok(new { ok = true });
});

// Oturum durumu kontrolü
app.MapGet("/api/auth/me", (HttpContext ctx) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    if (ctx.User.Identity?.IsAuthenticated == true)
        return Results.Ok(new { authenticated = true, user = ctx.User.Identity.Name ?? "" });
    return Results.Ok(new { authenticated = false });
});

// Çıkış (sunucu çerezini temizler)
app.MapPost("/api/logout", async (HttpContext ctx) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
    return Results.Ok(new { ok = true });
});

// Anlık görüntü (ilk yükleme / canlı yedek yoklama)
app.MapGet("/api/snapshot", (HttpContext ctx, LiveState state) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache, must-revalidate";
    ctx.Response.Headers.Pragma = "no-cache";
    return Results.Content(state.CurrentJson, "application/json; charset=utf-8");
}).RequireAuthorization();

// Canlı yayın (Server-Sent Events)
app.MapGet("/api/stream", async (HttpContext ctx, SseHub hub, LiveState state) =>
{
    var ct = ctx.RequestAborted;
    ctx.Response.Headers.ContentType = "text/event-stream; charset=utf-8";
    ctx.Response.Headers.CacheControl = "no-store, no-cache, no-transform";
    ctx.Response.Headers["X-Accel-Buffering"] = "no";
    ctx.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();

    var (id, reader) = hub.Subscribe();
    try
    {
        await ctx.Response.WriteAsync(": furpa-live-stream\nretry: 2500\n\n", ct);
        await ctx.Response.WriteAsync($"event: snapshot\ndata: {state.CurrentJson}\n\n", ct);
        await ctx.Response.Body.FlushAsync(ct);

        while (!ct.IsCancellationRequested)
        {
            using var beat = CancellationTokenSource.CreateLinkedTokenSource(ct);
            beat.CancelAfter(TimeSpan.FromSeconds(10));
            try
            {
                if (!await reader.WaitToReadAsync(beat.Token)) break;
                while (reader.TryRead(out var msg)) await ctx.Response.WriteAsync(msg, ct);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                await ctx.Response.WriteAsync(": ping\n\n", ct);
            }
            await ctx.Response.Body.FlushAsync(ct);
        }
    }
    catch (OperationCanceledException) { }
    finally { hub.Unsubscribe(id); }
}).RequireAuthorization();

// Geçmiş tarih / tarih aralığı (yyyy-MM-dd)
app.MapGet("/api/history", async (HttpContext ctx, HistoryService history) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    static bool TryDate(string? s, out DateTime d) =>
        DateTime.TryParseExact(s, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out d);

    if (!TryDate(ctx.Request.Query["from"], out var from) || !TryDate(ctx.Request.Query["to"], out var to))
        return Results.Json(new { error = "Tarih biçimi yyyy-MM-dd olmalı." }, statusCode: 400);
    var today = DateTime.Now.Date;
    if (from > today) return Results.Json(new { error = "Başlangıç tarihi gelecekte olamaz." }, statusCode: 400);
    if (to > today) to = today;
    if (to < from) (from, to) = (to, from);
    if ((to - from).TotalDays > 800) return Results.Json(new { error = "En fazla 800 günlük aralık seçilebilir." }, statusCode: 400);

    try { return Results.Content(await history.GetAsync(from, to, ctx.RequestAborted), "application/json; charset=utf-8"); }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "Geçmiş veri hatası"); return Results.Json(new { error = "Geçmiş veriler alınırken bir hata oluştu." }, statusCode: 500); }
}).RequireAuthorization();

// Rapor: gün × şube kırılımı + hava durumu
app.MapGet("/api/report", async (HttpContext ctx, ReportService report) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    static bool TryDate(string? s, out DateTime d) =>
        DateTime.TryParseExact(s, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out d);

    if (!TryDate(ctx.Request.Query["from"], out var from) || !TryDate(ctx.Request.Query["to"], out var to))
        return Results.Json(new { error = "Tarih biçimi yyyy-MM-dd olmalı." }, statusCode: 400);
    var today = DateTime.Now.Date;
    if (from > today) return Results.Json(new { error = "Başlangıç tarihi gelecekte olamaz." }, statusCode: 400);
    if (to > today) to = today;
    if (to < from) (from, to) = (to, from);
    if ((to - from).TotalDays > 800) return Results.Json(new { error = "En fazla 800 günlük aralık seçilebilir." }, statusCode: 400);

    try { return Results.Content(await report.GetAsync(from, to, ctx.RequestAborted), "application/json; charset=utf-8"); }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "Rapor hatası"); return Results.Json(new { error = "Rapor hazırlanırken bir hata oluştu." }, statusCode: 500); }
}).RequireAuthorization();

// Döviz ve altın kurları (USD, EUR, Gram Altın, Çeyrek Altın)
app.MapGet("/api/markets", async (HttpContext ctx, MarketService markets) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    try { return Results.Content(await markets.GetJsonAsync(ctx.RequestAborted), "application/json; charset=utf-8"); }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "Piyasa verisi hatası"); return Results.Json(new { ok = false, error = "Piyasa verileri alınamadı." }, statusCode: 500); }
}).RequireAuthorization();

// Toplu satışlar (varsayılan >= 10.000 TL başarılı fişler + fiş/ödeme detayı)
app.MapGet("/api/bulk", async (HttpContext ctx, BulkSalesService bulk) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    static bool TryDate(string? s, out DateTime d) =>
        DateTime.TryParseExact(s, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out d);

    if (!TryDate(ctx.Request.Query["from"], out var from) || !TryDate(ctx.Request.Query["to"], out var to))
        return Results.Json(new { error = "Tarih biçimi yyyy-MM-dd olmalı." }, statusCode: 400);
    double min = 10000;
    if (double.TryParse(ctx.Request.Query["min"], System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var parsedMin) && parsedMin >= 1000)
        min = parsedMin;

    var today = DateTime.Now.Date;
    if (from > today) return Results.Json(new { error = "Başlangıç tarihi gelecekte olamaz." }, statusCode: 400);
    if (to > today) to = today;
    if (to < from) (from, to) = (to, from);
    if ((to - from).TotalDays > 800) return Results.Json(new { error = "En fazla 800 günlük aralık seçilebilir." }, statusCode: 400);

    try { return Results.Content(await bulk.GetListJsonAsync(from, to, min, ctx.RequestAborted), "application/json; charset=utf-8"); }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "Toplu satış listesi hatası"); return Results.Json(new { error = "Toplu satış verileri alınırken bir hata oluştu." }, statusCode: 500); }
}).RequireAuthorization();

app.MapGet("/api/bulk/detail", async (HttpContext ctx, BulkSalesService bulk) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    var uuid = ctx.Request.Query["uuid"].ToString();
    if (string.IsNullOrWhiteSpace(uuid) || uuid.Length > 80)
        return Results.Json(new { error = "Fiş kimliği (uuid) geçersiz." }, statusCode: 400);
    try
    {
        var json = await bulk.GetDetailJsonAsync(uuid, ctx.RequestAborted);
        return json is null
            ? Results.Json(new { error = "Fiş detayı bulunamadı." }, statusCode: 404)
            : Results.Content(json, "application/json; charset=utf-8");
    }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "Fiş detayı hatası"); return Results.Json(new { error = "Fiş detayı alınırken bir hata oluştu." }, statusCode: 500); }
}).RequireAuthorization();

// Şube bazlı fiş listesi (Fiş Göster sayfası için)
app.MapGet("/api/receipts", async (HttpContext ctx, BulkSalesService bulk) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    var market = ctx.Request.Query["market"].ToString().Trim();
    if (string.IsNullOrWhiteSpace(market) || market.Length > 32)
        return Results.Json(new { error = "Şube kodu gerekli." }, statusCode: 400);

    static bool TryDate(string? s, out DateTime d) =>
        DateTime.TryParseExact(s, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out d);

    var today = DateTime.Now.Date;
    var from = TryDate(ctx.Request.Query["from"], out var f) ? f : today;
    var to = TryDate(ctx.Request.Query["to"], out var t) ? t : from;
    if (from > today) from = today;
    if (to > today) to = today;
    if (to < from) (from, to) = (to, from);
    if ((to - from).TotalDays > 31) return Results.Json(new { error = "Fiş aramada en fazla 31 günlük aralık seçilebilir." }, statusCode: 400);

    var q = ctx.Request.Query["q"].ToString();
    if (q.Length > 80) q = q[..80];
    var pay = ctx.Request.Query["pay"].ToString().Trim();
    if (pay.Length > 80 || pay.Equals("all", StringComparison.OrdinalIgnoreCase)) pay = "";

    try { return Results.Content(await bulk.GetStoreReceiptsJsonAsync(market, from, to, q, pay, ctx.RequestAborted), "application/json; charset=utf-8"); }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "Şube fiş listesi hatası"); return Results.Json(new { error = "Fiş listesi alınırken bir hata oluştu." }, statusCode: 500); }
}).RequireAuthorization();

// Ödeme kanalına göre şube kırılımı (Ödeme Dağılımı sayfasında satıra tıklandığında)
app.MapGet("/api/payments/stores", async (HttpContext ctx, BulkSalesService bulk) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    var method = ctx.Request.Query["method"].ToString().Trim();
    if (string.IsNullOrWhiteSpace(method) || method.Length > 100)
        return Results.Json(new { error = "Ödeme tipi gerekli." }, statusCode: 400);

    static bool TryDate(string? s, out DateTime d) =>
        DateTime.TryParseExact(s, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out d);

    var today = DateTime.Now.Date;
    var from = TryDate(ctx.Request.Query["from"], out var f) ? f : today;
    var to = TryDate(ctx.Request.Query["to"], out var t) ? t : from;
    if (from > today) from = today;
    if (to > today) to = today;
    if (to < from) (from, to) = (to, from);
    if ((to - from).TotalDays > 800) return Results.Json(new { error = "En fazla 800 günlük aralık seçilebilir." }, statusCode: 400);

    try { return Results.Content(await bulk.GetPaymentStoresJsonAsync(method, from, to, ctx.RequestAborted), "application/json; charset=utf-8"); }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "Ödeme tipi şube detayı hatası"); return Results.Json(new { error = "Şube detayı alınırken bir hata oluştu." }, statusCode: 500); }
}).RequireAuthorization();

// En çok satan ürünler + Mikro reyon/ana grup dağılımı
app.MapGet("/api/products", async (HttpContext ctx, ProductService products) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    static bool TryDate(string? s, out DateTime d) =>
        DateTime.TryParseExact(s, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out d);

    var today = DateTime.Now.Date;
    var from = TryDate(ctx.Request.Query["from"], out var f) ? f : today;
    var to = TryDate(ctx.Request.Query["to"], out var t) ? t : today;
    if (from > today) from = today;
    if (to > today) to = today;
    if (to < from) (from, to) = (to, from);
    if ((to - from).TotalDays > 90) return Results.Json(new { error = "En fazla 90 günlük aralık seçilebilir." }, statusCode: 400);

    try { return Results.Content(await products.GetJsonAsync(from, to, ctx.Request.Query["q"].ToString(), ctx.RequestAborted), "application/json; charset=utf-8"); }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "Ürün raporu hatası"); return Results.Json(new { error = "Ürün verileri alınırken bir hata oluştu." }, statusCode: 500); }
}).RequireAuthorization();

// Asistan sesli konuşma (Azure nöral kadın ses; anahtar yoksa istemci tarayıcı sesine döner)
app.MapGet("/api/tts/status", (HttpContext ctx, TtsService tts) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    return Results.Ok(new { enabled = tts.Enabled, voice = tts.Voice });
}).RequireAuthorization();

app.MapPost("/api/tts", async (HttpContext ctx, TtsService tts) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    TtsRequest? req;
    try { req = await ctx.Request.ReadFromJsonAsync<TtsRequest>(ctx.RequestAborted); }
    catch { return Results.Json(new { error = "Geçersiz istek." }, statusCode: 400); }
    if (req is null || string.IsNullOrWhiteSpace(req.Text)) return Results.Json(new { error = "Metin gerekli." }, statusCode: 400);
    if (req.Text.Length > 1000) return Results.Json(new { error = "Metin çok uzun." }, statusCode: 400);
    if (!tts.Enabled) return Results.Json(new { error = "Sesli konuşma servisi tanımlı değil." }, statusCode: 503);
    try
    {
        var audio = await tts.SynthesizeAsync(req.Text, ctx.RequestAborted);
        return audio is null
            ? Results.Json(new { error = "Ses üretilemedi." }, statusCode: 502)
            : Results.File(audio, "audio/mpeg");
    }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
}).RequireAuthorization().RequireRateLimiting("tts");

// Asistan yapay zekâ (Gemini + sunucu veri araçları)
app.MapGet("/api/ai/status", (HttpContext ctx, AiAssistantService ai) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    return Results.Ok(new { enabled = ai.Enabled, model = ai.Model });
}).RequireAuthorization();

app.MapGet("/api/ai/models", async (HttpContext ctx, AiAssistantService ai) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    if (!ai.Enabled) return Results.Json(new { error = "Yapay zekâ servisi tanımlı değil." }, statusCode: 503);
    try { return Results.Ok(new { selected = ai.Model, available = await ai.ListModelsAsync(ctx.RequestAborted) }); }
    catch (Exception ex) { app.Logger.LogError(ex, "AI model listesi hatası"); return Results.Json(new { error = "Model listesi alınamadı." }, statusCode: 502); }
}).RequireAuthorization();

app.MapPost("/api/ai/chat", async (HttpContext ctx, AiAssistantService ai) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    AiChatRequest? req;
    try { req = await ctx.Request.ReadFromJsonAsync<AiChatRequest>(ctx.RequestAborted); }
    catch { return Results.Json(new { error = "Geçersiz istek." }, statusCode: 400); }
    if (req?.Messages is null || req.Messages.Count == 0) return Results.Json(new { error = "Soru gerekli." }, statusCode: 400);
    if (req.Messages.Count > 20 || req.Messages.Any(m => (m.Text?.Length ?? 0) > 2000))
        return Results.Json(new { error = "Sohbet geçmişi veya mesaj boyutu sınırı aşıldı." }, statusCode: 400);
    if (!ai.Enabled) return Results.Json(new { error = "Yapay zekâ servisi tanımlı değil." }, statusCode: 503);
    try
    {
        var text = await ai.ChatAsync(req.Messages, req.Page, req.From, req.To, ctx.RequestAborted);
        return Results.Json(new { text });
    }
    catch (OperationCanceledException) { return Results.StatusCode(499); }
    catch (Exception ex) { app.Logger.LogError(ex, "AI sohbet hatası"); return Results.Json(new { error = "Yapay zekâ servisinden yanıt alınamadı." }, statusCode: 502); }
}).RequireAuthorization().RequireRateLimiting("ai");

var loginHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
app.MapPost("/api/login", async (HttpContext ctx) =>
{
    ctx.Response.Headers.CacheControl = "no-store, no-cache";
    LoginRequest? req;
    try
    {
        req = await ctx.Request.ReadFromJsonAsync<LoginRequest>(ctx.RequestAborted);
    }
    catch
    {
        return Results.Json(new { error = "Geçersiz istek gövdesi." }, statusCode: 400);
    }

    if (req is null || string.IsNullOrWhiteSpace(req.Email) || string.IsNullOrWhiteSpace(req.Password))
        return Results.Json(new { error = "E-posta ve şifre gerekli." }, statusCode: 400);

    var email = req.Email.Trim();
    static bool HasExplicitFail(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return false;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind == JsonValueKind.Object)
            {
                foreach (var p in doc.RootElement.EnumerateObject())
                {
                    if ((p.Name.Equals("success", StringComparison.OrdinalIgnoreCase)
                         || p.Name.Equals("isSuccess", StringComparison.OrdinalIgnoreCase)
                         || p.Name.Equals("ok", StringComparison.OrdinalIgnoreCase))
                        && p.Value.ValueKind == JsonValueKind.False)
                        return true;
                }
            }
        }
        catch { }
        return false;
    }

    try
    {
        bool ok = false;
        int lastStatus = 401;

        // 1) Öncelik: HTTPS 5025 Authentication/giris (userName + password)
        using (var resp1 = await loginHttp.PostAsJsonAsync(
            "https://ciro.furpa.com.tr:5025/api/Authentication/giris",
            new { userName = email, password = req.Password },
            ctx.RequestAborted))
        {
            lastStatus = (int)resp1.StatusCode;
            var body1 = await resp1.Content.ReadAsStringAsync(ctx.RequestAborted);
            ok = resp1.IsSuccessStatusCode && !HasExplicitFail(body1);
        }

        // 2) Yedek: HTTP 5026 api/v3/kullanici/login (email + password)
        if (!ok)
        {
            try
            {
                using var resp2 = await loginHttp.PostAsJsonAsync(
                    "http://ciro.furpa.com.tr:5026/api/v3/kullanici/login",
                    new { email, password = req.Password },
                    ctx.RequestAborted);
                lastStatus = (int)resp2.StatusCode;
                var body2 = await resp2.Content.ReadAsStringAsync(ctx.RequestAborted);
                ok = resp2.IsSuccessStatusCode && !HasExplicitFail(body2);
            }
            catch (Exception ex2) when (ex2 is not OperationCanceledException)
            {
                app.Logger.LogWarning(ex2, "Yedek giriş servisi (5026) erişilemedi");
            }
        }

        if (!ok)
        {
            app.Logger.LogWarning("Giriş reddedildi: user={User}, lastStatus={Status}", email, lastStatus);
            return Results.Json(new { error = "E-posta veya şifre hatalı." }, statusCode: 401);
        }

        var claims = new[]
        {
            new Claim(ClaimTypes.Name, email),
            new Claim(ClaimTypes.Email, email)
        };
        var identity = new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme);
        var props = new AuthenticationProperties
        {
            IsPersistent = req.Remember,
            ExpiresUtc = req.Remember ? DateTimeOffset.UtcNow.AddDays(30) : DateTimeOffset.UtcNow.AddHours(12)
        };
        await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, new ClaimsPrincipal(identity), props);

        return Results.Ok(new { ok = true, user = email, accessToken = "cookie", expiresIn = req.Remember ? 30 * 86400 : 12 * 3600 });
    }
    catch (OperationCanceledException)
    {
        return Results.StatusCode(499);
    }
    catch (Exception ex)
    {
        app.Logger.LogError(ex, "Giriş servisi bağlantı hatası");
        return Results.Json(new { error = "Giriş servisine bağlanılamadı." }, statusCode: 502);
    }
}).RequireRateLimiting("login");

app.Run();

record LoginRequest(string Email, string Password, bool Remember = false);
record TtsRequest(string Text);
record AiChatRequest(List<ChatTurn> Messages, string? Page, string? From, string? To);
