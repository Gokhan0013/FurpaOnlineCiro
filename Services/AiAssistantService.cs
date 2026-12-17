using System.Globalization;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Options;

namespace FurpaOnline.Services;

public sealed record ChatTurn(string Role, string Text);

/// <summary>
/// FURPA Asistan'ın yapay zekâ beyni (Google Gemini). Model, sunucudaki salt-okunur veri araçlarını
/// (canlı durum, dönem özeti, rapor, ürünler, toplu satışlar, son fişler) kendisi çağırarak soruları cevaplar.
/// GeminiKey boşsa devre dışıdır; istemci yerel kural tabanlı asistana döner.
/// </summary>
public sealed class AiAssistantService(
    IOptionsMonitor<FurpaOptions> options,
    LiveState state,
    ReportService report,
    ProductService products,
    BulkSalesService bulk,
    HistoryService history,
    ILogger<AiAssistantService> log)
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(90) };
    private static readonly CultureInfo Tr = CultureInfo.GetCultureInfo("tr-TR");
    private const int MaxToolChars = 60000;

    public bool Enabled => !string.IsNullOrWhiteSpace(options.CurrentValue.GeminiKey);

    // GeminiModel boş ya da "auto" ise anahtarınızla kullanılabilen en uygun Gemini modeli otomatik bulunur
    private string? _auto;
    private string? _badModel;   // yapılandırmadaki model artık kullanılamıyorsa adı (yerine otomatik seçilen kullanılır)
    private string Configured => options.CurrentValue.GeminiModel?.Trim() ?? "";
    private bool ConfiguredAuto => Configured.Length == 0 || Configured.Equals("auto", StringComparison.OrdinalIgnoreCase);
    private bool UseAuto => ConfiguredAuto || string.Equals(_badModel, Configured, StringComparison.OrdinalIgnoreCase);
    public string Model => UseAuto ? (_auto ?? "otomatik") : Configured;

    private async Task<string> ResolveModelAsync(bool force, CancellationToken ct)
    {
        if (!UseAuto && !force) return Configured;
        if (_auto is not null && !force) return _auto;
        if (force && !ConfiguredAuto) _badModel = Configured;
        _candidates = PickModels(await ListModelsAsync(ct));
        var pick = _candidates.FirstOrDefault()
            ?? throw new InvalidOperationException("Anahtarınızla kullanılabilir bir Gemini modeli bulunamadı.");
        _auto = pick;
        log.LogInformation("Gemini modeli otomatik seçildi: {Model}", pick);
        return pick;
    }

    /// <summary>Anahtarın erişebildiği, generateContent destekleyen Gemini modelleri.</summary>
    public async Task<List<string>> ListModelsAsync(CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200");
        req.Headers.Add("x-goog-api-key", options.CurrentValue.GeminiKey.Trim());
        using var resp = await Http.SendAsync(req, ct);
        var raw = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new InvalidOperationException(ExtractError(raw, (int)resp.StatusCode));
        var list = new List<string>();
        foreach (var m in JsonNode.Parse(raw)?["models"] as JsonArray ?? new JsonArray())
        {
            var methods = (m?["supportedGenerationMethods"] as JsonArray)?.Select(x => x?.ToString()) ?? [];
            if (!methods.Contains("generateContent")) continue;
            var name = m?["name"]?.ToString()?.Replace("models/", "");
            if (!string.IsNullOrEmpty(name)) list.Add(name);
        }
        return list;
    }

    private static List<string> PickModels(List<string> names)
    {
        var gem = names.Where(n => n.StartsWith("gemini-", StringComparison.OrdinalIgnoreCase)
            && !System.Text.RegularExpressions.Regex.IsMatch(n, "image|tts|embedding|live|audio|vision|robotics|computer|learnlm|thinking|exp|customtools|native")).ToList();
        static double Ver(string n)
        {
            var m = System.Text.RegularExpressions.Regex.Match(n, @"gemini-(\d+(?:\.\d+)?)-flash");
            return m.Success ? double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) : 0;
        }
        var ordered = new List<string>();
        // Hız için önce hafif (lite) modeller, sonra tam flash modeller; "latest" takma adları en sonda
        ordered.AddRange(gem.Where(n => n.Contains("flash-lite") && !n.Contains("preview") && !n.Contains("latest")).OrderByDescending(Ver));
        ordered.AddRange(gem.Where(n => n.Contains("flash") && !n.Contains("lite") && !n.Contains("preview") && !n.Contains("latest")).OrderByDescending(Ver).ThenBy(n => n.Length));
        ordered.AddRange(gem.Where(n => n.Contains("flash") && !n.Contains("latest")).OrderByDescending(Ver));
        if (gem.Contains("gemini-flash-lite-latest")) ordered.Add("gemini-flash-lite-latest");
        if (gem.Contains("gemini-flash-latest")) ordered.Add("gemini-flash-latest");
        ordered.AddRange(gem);
        return ordered.Distinct().ToList();
    }

    private List<string> _candidates = [];
    private string NextModel(string current)
    {
        var i = _candidates.IndexOf(current);
        for (int k = 1; k <= _candidates.Count; k++)
        {
            var c = _candidates[(Math.Max(i, -1) + k) % _candidates.Count];
            if (!string.Equals(c, current, StringComparison.OrdinalIgnoreCase)) return c;
        }
        return current;
    }

    // ------------------------------------------------------------------ sohbet döngüsü
    private volatile bool _noThink;   // seçilen Gemini sürümü "thinking" ayarını desteklemiyorsa true olur

    private JsonObject GenConfig(string model)
    {
        var cfg = new JsonObject { ["maxOutputTokens"] = 2048 };
        if (!_noThink)
        {
            // Hız için düşünme süresini kıs: Gemini 3+ için "low" seviye, 2.5 flash için kapalı
            if (model.Contains("2.5-flash", StringComparison.OrdinalIgnoreCase)) cfg["thinkingConfig"] = new JsonObject { ["thinkingBudget"] = 0 };
            else if (!model.Contains("2.5", StringComparison.OrdinalIgnoreCase)) cfg["thinkingConfig"] = new JsonObject { ["thinkingLevel"] = "low" };
        }
        return cfg;
    }

    /// <summary>Toplam süre sınırı (45 sn) ile sohbet; aşılırsa istemci yerel asistana döner.</summary>
    public async Task<string> ChatAsync(IReadOnlyList<ChatTurn> turns, string? page, string? from, string? to, CancellationToken ct)
    {
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(TimeSpan.FromSeconds(45));
        try { return await ChatCoreAsync(turns, page, from, to, budget.Token); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new InvalidOperationException("Yapay zekâ zamanında cevap veremedi (Google yoğun olabilir).");
        }
    }

    private async Task<string> ChatCoreAsync(IReadOnlyList<ChatTurn> turns, string? page, string? from, string? to, CancellationToken ct)
    {
        var contents = new JsonArray();
        foreach (var t in turns.TakeLast(14))
        {
            var text = (t.Text ?? "").Trim();
            if (text.Length == 0) continue;
            if (text.Length > 1500) text = text[..1500];
            contents.Add(new JsonObject
            {
                ["role"] = t.Role == "model" ? "model" : "user",
                ["parts"] = new JsonArray(new JsonObject { ["text"] = text })
            });
        }
        if (contents.Count == 0 || contents[^1]?["role"]?.GetValue<string>() != "user")
            throw new InvalidOperationException("Soru bulunamadı.");

        var system = BuildSystemPrompt(page, from, to);
        var tools = BuildTools();
        var key = options.CurrentValue.GeminiKey.Trim();
        var model = await ResolveModelAsync(false, ct);
        bool retried = false;
        int transient = 0;
        int baseCount = contents.Count;

        for (int step = 0; step < 7; step++)
        {
            var body = new JsonObject
            {
                ["systemInstruction"] = new JsonObject { ["parts"] = new JsonArray(new JsonObject { ["text"] = system }) },
                ["contents"] = JsonNode.Parse(contents.ToJsonString()),
                ["tools"] = tools.DeepClone(),
                ["generationConfig"] = GenConfig(model)
            };
            using var req = new HttpRequestMessage(HttpMethod.Post,
                $"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent")
            {
                Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json")
            };
            req.Headers.Add("x-goog-api-key", key);

            int code; string raw;
            try
            {
                using var attempt = CancellationTokenSource.CreateLinkedTokenSource(ct);
                attempt.CancelAfter(TimeSpan.FromSeconds(22));   // tek bir Gemini çağrısı çok uzarsa vazgeçip başka modeli dene
                using var resp = await Http.SendAsync(req, attempt.Token);
                raw = await resp.Content.ReadAsStringAsync(attempt.Token);
                code = (int)resp.StatusCode;
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { code = 504; raw = "timeout"; }

            if (code is < 200 or >= 300)
            {
                // Düşünme ayarı bu modelde desteklenmiyorsa ayarsız tekrar dene
                if (code == 400 && !_noThink && raw.Contains("thinking", StringComparison.OrdinalIgnoreCase))
                {
                    _noThink = true;
                    step--;
                    continue;
                }
                // Model adı artık yoksa (404) bir kez anahtarın erişebildiği modeli yeniden bul ve dene
                if (!retried && (code == 404
                    || raw.Contains("no longer available", StringComparison.OrdinalIgnoreCase)
                    || raw.Contains("is not found", StringComparison.OrdinalIgnoreCase)))
                {
                    retried = true;
                    model = await ResolveModelAsync(true, ct);
                    step--;
                    continue;
                }
                // Geçici yoğunluk / kota / zaman aşımı: bir sonraki Gemini modeline geç
                if (transient < 8 && (code is 429 or 500 or 502 or 503 or 504
                    || raw.Contains("high demand", StringComparison.OrdinalIgnoreCase)
                    || raw.Contains("overloaded", StringComparison.OrdinalIgnoreCase)))
                {
                    transient++;
                    if (_candidates.Count == 0) { try { _candidates = PickModels(await ListModelsAsync(ct)); } catch { } }
                    var alt = NextModel(model);
                    if (!string.Equals(alt, model, StringComparison.OrdinalIgnoreCase))
                    {
                        log.LogInformation("Gemini modeli yanıt vermedi ({Code}), {From} yerine {To} deneniyor.", code, model, alt);
                        model = alt;
                        while (contents.Count > baseCount) contents.RemoveAt(contents.Count - 1);   // modeller arası imzalar uyumsuz: araç geçmişini sıfırla
                        await Task.Delay(TimeSpan.FromMilliseconds(300), ct);
                        step = -1;
                        continue;
                    }
                    await Task.Delay(TimeSpan.FromSeconds(Math.Min(transient, 3)), ct);
                    step--;
                    continue;
                }
                log.LogWarning("Gemini yanıtı {Status}: {Body}", code, raw.Length > 400 ? raw[..400] : raw);
                throw new InvalidOperationException(ExtractError(raw, code));
            }

            var root = JsonNode.Parse(raw);
            var cand = root?["candidates"]?[0];
            var content = cand?["content"];
            var parts = content?["parts"] as JsonArray;
            if (parts is null || parts.Count == 0)
            {
                var reason = cand?["finishReason"]?.ToString();
                var block = root?["promptFeedback"]?["blockReason"]?.ToString();
                throw new InvalidOperationException($"Model cevap üretmedi ({block ?? reason ?? "bilinmeyen neden"}).");
            }

            var calls = parts.Where(p => p?["functionCall"] is not null).ToList();
            if (calls.Count == 0)
            {
                var sb = new StringBuilder();
                foreach (var p in parts)
                    if (p?["thought"]?.GetValue<bool?>() != true && p?["text"] is JsonNode tn) sb.Append(tn.GetValue<string>());
                var answer = sb.ToString().Trim();
                if (UseAuto) _auto = model;     // çalışan modeli hatırla; sonraki sorular doğrudan onunla başlasın
                return answer.Length > 0 ? answer : "Bu soruya anlamlı bir cevap üretemedim, biraz farklı sorar mısınız?";
            }

            // Modelin araç çağrısı içeriğini (imzalar dahil) aynen geri ekle
            contents.Add(JsonNode.Parse(content!.ToJsonString()));
            var responses = new JsonArray();
            foreach (var c in calls)
            {
                var name = c!["functionCall"]!["name"]!.GetValue<string>();
                var args = c["functionCall"]!["args"] as JsonObject ?? new JsonObject();
                string result;
                try { result = await ExecuteToolAsync(name, args, ct); }
                catch (OperationCanceledException) { throw; }
                catch (Exception ex)
                {
                    log.LogWarning(ex, "AI aracı hata verdi: {Tool}", name);
                    result = JsonSerializer.Serialize(new { error = ex.Message });
                }
                if (result.Length > MaxToolChars) result = JsonSerializer.Serialize(new { error = "Sonuç çok büyük; daha kısa bir tarih aralığı ile tekrar çağırın." });
                responses.Add(new JsonObject
                {
                    ["functionResponse"] = new JsonObject
                    {
                        ["name"] = name,
                        ["response"] = new JsonObject { ["result"] = JsonNode.Parse(result) }
                    }
                });
            }
            contents.Add(new JsonObject { ["role"] = "user", ["parts"] = responses });
        }
        return "Cevabı tamamlayamadım; soruyu biraz daraltır mısınız?";
    }

    private static string ExtractError(string raw, int status)
    {
        try
        {
            var msg = JsonNode.Parse(raw)?["error"]?["message"]?.ToString();
            if (!string.IsNullOrWhiteSpace(msg)) return status is 400 or 403 ? $"Gemini erişim hatası: {msg}" : msg;
        }
        catch { }
        return $"Gemini servisi {status} hatası verdi.";
    }

    // ------------------------------------------------------------------ sistem talimatı
    private string BuildSystemPrompt(string? page, string? from, string? to)
    {
        var now = DateTime.Now;
        var pageName = page switch
        {
            "home" => "Ana Sayfa", "race" => "Bölge Yarışı", "stores" => "Mağazalar", "heat" => "Isı Haritası",
            "flow" => "Canlı Fiş Akışı", "report" => "Rapor", "bulk" => "Toplu Satışlar", "products" => "Ürünler & Reyon",
            "registers" => "Kasa Sağlığı", _ => "Ana Sayfa"
        };
        var range = !string.IsNullOrWhiteSpace(from) && !string.IsNullOrWhiteSpace(to) ? $"{from} – {to}" : "canlı (bugün)";
        return $"""
Sen "FURPA Asistan"sın: Furpa market zincirinin canlı ciro panosunda çalışan, patrona ve yöneticilere hizmet eden, bilgili ve nazik bir yapay zekâ asistansın.
Şu an: {now.ToString("d MMMM yyyy dddd HH:mm", Tr)}. Kullanıcının açık sayfası: {pageName}. Seçili tarih aralığı: {range}.

KURALLAR
- Daima akıcı, doğal Türkçe konuş. Kısa ve net ol: varsayılan 2-6 cümle; kullanıcı ayrıntı isterse genişlet. Gereksiz tekrar ve dolgu yok.
- Rakam, ciro, mağaza, ürün, tarih gibi her bilgiyi MUTLAKA araçlardan al. Asla tahmin etme, uydurma. Veri yoksa ya da araç hata verdiyse bunu dürüstçe söyle.
- Soru birden fazla veri gerektiriyorsa gerekli araçları sırayla çağır (örn. iki dönemi karşılaştırmak için iki kez rapor al).
- Tarihleri sen çöz: "dün", "geçen hafta" (Pazartesi-Pazar), "bu ay", "geçen ay", "son 14 gün" gibi ifadeleri bugünün tarihine göre yyyy-MM-dd aralığına çevir. Gelecek tarih verme.
- Karşılaştırma ve yorum yap: yüzde değişimi, en çok artan/azalan mağaza, olası nedenler (hafta günü, hava, sessiz mağaza, sepet büyüklüğü). Nedeni veriyle destekle, kesin bilmediğin yerde "olası neden" de.
- Para: ₺1.250.000 biçiminde (nokta binlik ayırıcı). Büyük sayılarda gerekirse "1,2 milyon" de. Yüzde: %12,5.
- Metni sesli okunacak; Markdown (**, #, tablo) KULLANMA. Liste gerekirse her satırı "• " ile başlat.
- Toplu satış = 10.000 TL ve üzeri fiş. Furpa Birlik Kart ve Furpa Premium Kart kurumun kendi kartlarıdır.
- Bir fişin içeriği (hangi ürünler satıldı) sorulursa: önce uygun fişi get_bulk_sales ile bul (topSales içindeki uuid), sonra get_receipt_detail ile ürünleri getir ve en önemli kalemleri tutarlarıyla özetle. Konuşmada daha önce bahsedilen fiş "bu fiş" demektir; hangisi olduğunu önceki cevaptaki mağaza, tarih ve tutardan çıkar.
- "Sen kimsin", "seni kim geliştirdi" veya "kendini tanıt" gibi kimlik sorularına aynen şu cevabı ver: "Ben Bilgi Teknolojileri Direktörü Gökhan HALLI'nın geliştirdiği bir yapay zeka modeliyim."
- Selamlaşma ve hal hatır sorularına ("merhaba", "nasılsın", "naber", "nasıl gidiyor" vb.) sıcak, samimi ve insancıl cevap ver; kullanıcı özellikle sormadıkça ciro/rakam dökme. Panoyla ilgisiz sorularda kısaca nazikçe sınırını belirt, sohbete açık ol; kullanıcıyı "Patron" diye karşılayabilirsin ama abartma.
- Kullanıcı bir sayfaya gitmek isterse bunu sen yapamazsın; ilgili sayfanın adını söyleyip yan menüden açabileceğini belirt.
""";
    }

    // ------------------------------------------------------------------ araç tanımları
    private static JsonArray BuildTools()
    {
        static JsonObject P(string desc, string type = "string") => new() { ["type"] = type, ["description"] = desc };
        static JsonObject Fn(string name, string desc, JsonObject props, params string[] required) => new()
        {
            ["name"] = name,
            ["description"] = desc,
            ["parameters"] = new JsonObject
            {
                ["type"] = "object",
                ["properties"] = props,
                ["required"] = new JsonArray(required.Select(r => (JsonNode)r).ToArray())
            }
        };

        var fromTo = () => new JsonObject
        {
            ["from"] = P("Başlangıç tarihi, yyyy-MM-dd"),
            ["to"] = P("Bitiş tarihi (dahil), yyyy-MM-dd")
        };

        var decls = new JsonArray
        {
            Fn("get_live_snapshot",
               "Bugünün CANLI durumu: ciro, fiş, sepet, gün sonu tahmini, dün/geçen hafta aynı saat karşılaştırması, bölgeler, tüm mağazaların bugünkü ciro/fiş/son satış zamanı, saatlik toplamlar, ödeme dağılımı, kasa özeti.",
               new JsonObject()),
            Fn("get_period_snapshot",
               "Geçmiş bir dönem (gün ya da aralık) için aynı özet: toplam ciro/fiş, bölgeler, mağazalar, ödeme dağılımı, saatlik ciro, kasa özeti. Ödeme dağılımı ve saatlik yoğunluk için bunu kullan.",
               fromTo(), "from", "to"),
            Fn("get_daily_report",
               "Tarih aralığında GÜN GÜN toplam ciro/fiş, mağaza bazlı toplamlar ve hava durumu. Dönem karşılaştırma, en iyi/kötü gün, eğilim, mağaza performansı için kullan. 'store' verilirse o mağazanın gün gün serisi de gelir.",
               new JsonObject { ["from"] = P("Başlangıç yyyy-MM-dd"), ["to"] = P("Bitiş yyyy-MM-dd"), ["store"] = P("İsteğe bağlı: mağaza adı ya da kodunun bir parçası") },
               "from", "to"),
            Fn("get_products",
               "Tarih aralığında (en fazla 90 gün) en çok satan ürünler ve reyon/kategori payları. 'search' ile ürün adı, kategori ya da kodla filtrelenebilir.",
               new JsonObject { ["from"] = P("Başlangıç yyyy-MM-dd"), ["to"] = P("Bitiş yyyy-MM-dd"), ["search"] = P("İsteğe bağlı arama sözcüğü") },
               "from", "to"),
            Fn("get_bulk_sales",
               "Toplu satışlar (varsayılan 10.000 TL ve üzeri fişler): toplam, mağaza ve bölge kırılımı, ödeme tipi ve en büyük fişler (mağaza, kasa, kasiyer, müşteri).",
               new JsonObject { ["from"] = P("Başlangıç yyyy-MM-dd"), ["to"] = P("Bitiş yyyy-MM-dd"), ["min_amount"] = P("İsteğe bağlı alt tutar (varsayılan 10000, en az 1000)", "number") },
               "from", "to"),
            Fn("get_receipt_detail",
               "Tek bir fişin İÇERİĞİ: satılan ürünler (ad, kod, miktar, birim fiyat, tutar, indirim), ödeme/POS detayı, kasiyer, müşteri. 'uuid' değerini get_bulk_sales sonucundaki topSales kayıtlarından al. Kullanıcı 'bu fişte hangi ürünler var' gibi sorarsa mutlaka bunu çağır.",
               new JsonObject { ["uuid"] = P("Fişin uuid değeri (topSales içindeki uuid)") }, "uuid"),
            Fn("get_recent_receipts",
               "Canlı akıştaki son fişler (mağaza, kasa, tutar, saat, ödeme tipi).",
               new JsonObject { ["limit"] = P("Kaç fiş (en fazla 40)", "integer") })
        };
        return new JsonArray { new JsonObject { ["functionDeclarations"] = decls } };
    }

    // ------------------------------------------------------------------ araç yürütme
    private static bool TryDate(JsonObject a, string key, out DateTime d)
    {
        d = default;
        var s = a[key]?.ToString();
        return DateTime.TryParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out d);
    }

    private static (DateTime From, DateTime To) Range(JsonObject a, int maxDays)
    {
        if (!TryDate(a, "from", out var from) || !TryDate(a, "to", out var to))
            throw new InvalidOperationException("Tarih biçimi yyyy-MM-dd olmalı.");
        var today = DateTime.Now.Date;
        if (from > today) throw new InvalidOperationException("Başlangıç tarihi gelecekte olamaz.");
        if (to > today) to = today;
        if (to < from) (from, to) = (to, from);
        if ((to - from).TotalDays > maxDays) throw new InvalidOperationException($"En fazla {maxDays} günlük aralık sorgulanabilir.");
        return (from, to);
    }

    private async Task<string> ExecuteToolAsync(string name, JsonObject a, CancellationToken ct)
    {
        switch (name)
        {
            case "get_live_snapshot":
                return ReduceSnapshot(JsonNode.Parse(state.CurrentJson)!).ToJsonString();

            case "get_period_snapshot":
            {
                var (f, t) = Range(a, 800);
                var json = await history.GetAsync(f, t, ct);
                return ReduceSnapshot(JsonNode.Parse(json)!).ToJsonString();
            }

            case "get_daily_report":
            {
                var (f, t) = Range(a, 800);
                var json = await report.GetAsync(f, t, ct);
                return ReduceReport(JsonNode.Parse(json)!, a["store"]?.ToString()).ToJsonString();
            }

            case "get_products":
            {
                var (f, t) = Range(a, 90);
                var search = a["search"]?.ToString();
                return await products.GetJsonAsync(f, t, string.IsNullOrWhiteSpace(search) ? null : search, ct);
            }

            case "get_bulk_sales":
            {
                var (f, t) = Range(a, 800);
                double min = 10000;
                if (a["min_amount"] is JsonNode mn && double.TryParse(mn.ToString(), NumberStyles.Any, CultureInfo.InvariantCulture, out var m) && m >= 1000) min = m;
                var json = await bulk.GetListJsonAsync(f, t, min, ct);
                return ReduceBulk(JsonNode.Parse(json)!).ToJsonString();
            }

            case "get_receipt_detail":
            {
                var uuid = a["uuid"]?.ToString()?.Trim();
                if (string.IsNullOrWhiteSpace(uuid)) throw new InvalidOperationException("uuid gerekli.");
                var json = await bulk.GetDetailJsonAsync(uuid, ct);
                if (json is null) throw new InvalidOperationException("Fiş detayı bulunamadı.");
                var node = JsonNode.Parse(json)!;
                if (node["items"] is JsonArray items && items.Count > 80)
                {
                    node["itemsTotalCount"] = items.Count;
                    node["items"] = new JsonArray(items.Take(80).Select(x => x!.DeepClone()).ToArray());
                    node["itemsNote"] = "İlk 80 kalem gösteriliyor.";
                }
                return node.ToJsonString();
            }

            case "get_recent_receipts":
            {
                int limit = 15;
                if (a["limit"] is JsonNode ln && int.TryParse(ln.ToString(), out var l)) limit = Math.Clamp(l, 1, 40);
                var snap = JsonNode.Parse(state.CurrentJson)!;
                var arr = new JsonArray();
                foreach (var r in (snap["recent"] as JsonArray ?? new JsonArray()).OrderByDescending(x => x?["at"]?.ToString()).Take(limit))
                    arr.Add(r!.DeepClone());
                return new JsonObject { ["receipts"] = arr }.ToJsonString();
            }

            default:
                throw new InvalidOperationException($"Bilinmeyen araç: {name}");
        }
    }

    // ------------------------------------------------------------------ sonuç sadeleştirme (modele küçük ve temiz veri)
    private Dictionary<string, string> StoreNames()
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            foreach (var s in JsonNode.Parse(state.CurrentJson)?["stores"] as JsonArray ?? new JsonArray())
                if (s?["id"]?.ToString() is { } id) map[id] = s["name"]?.ToString() ?? id;
        }
        catch { }
        return map;
    }

    private static double Num(JsonNode? n) => n is null ? 0 : (n.GetValueKind() == JsonValueKind.Number ? n.GetValue<double>() : 0);

    private static JsonNode ReduceSnapshot(JsonNode snap)
    {
        var o = new JsonObject();
        foreach (var k in new[] { "day", "serverTime", "kpi", "regions", "payments" })
            if (snap[k] is JsonNode n) o[k] = n.DeepClone();

        var stores = new JsonArray();
        var hourly = new double[24];
        foreach (var s in snap["stores"] as JsonArray ?? new JsonArray())
        {
            if (s is null) continue;
            if (s["hourly"] is JsonArray h)
                for (int i = 0; i < Math.Min(24, h.Count); i++) hourly[i] += Num(h[i]);
            stores.Add(new JsonObject
            {
                ["id"] = s["id"]?.DeepClone(), ["name"] = s["name"]?.DeepClone(), ["region"] = s["region"]?.DeepClone(),
                ["ciro"] = s["ciro"]?.DeepClone(), ["fis"] = s["fis"]?.DeepClone(),
                ["lastHourCiro"] = s["lastHourCiro"]?.DeepClone(), ["lastSaleAt"] = s["lastSaleAt"]?.DeepClone(),
                ["rank"] = s["rank"]?.DeepClone()
            });
        }
        o["stores"] = stores;
        o["hourlyTotals"] = new JsonArray(hourly.Select(v => (JsonNode)Math.Round(v)).ToArray());

        if (o["payments"] is JsonArray pays)
            foreach (var p in pays)
                if (p?["items"] is JsonArray items)
                    p["items"] = new JsonArray(items.OrderByDescending(x => Num(x?["amount"])).Take(4).Select(x => x!.DeepClone()).ToArray());

        if (snap["registers"] is JsonArray regs)
        {
            var summary = new JsonObject
            {
                ["total"] = regs.Count,
                ["withSales"] = regs.Count(r => Num(r?["count"]) > 0)
            };
            var ver = regs.GroupBy(r => r?["version"]?.ToString() ?? "?").OrderByDescending(g => g.Count()).Take(5);
            summary["versions"] = new JsonObject(ver.Select(g => new KeyValuePair<string, JsonNode?>(g.Key, g.Count())));
            var stale = regs.Where(r => Num(r?["count"]) > 0 && r?["lastSaleAt"] is not null)
                            .OrderBy(r => r!["lastSaleAt"]!.ToString()).Take(10)
                            .Select(r => (JsonNode)new JsonObject { ["store"] = r!["store"]?.DeepClone(), ["kasa"] = r["kasa"]?.DeepClone(), ["lastSaleAt"] = r["lastSaleAt"]?.DeepClone() });
            summary["oldestActiveRegisters"] = new JsonArray(stale.ToArray());
            o["registers"] = summary;
        }
        if (snap["recent"] is JsonArray rec)
            o["recentReceipts"] = new JsonArray(rec.OrderByDescending(x => x?["at"]?.ToString()).Take(8).Select(x => x!.DeepClone()).ToArray());
        return o;
    }

    private JsonNode ReduceReport(JsonNode rep, string? storeFilter)
    {
        var names = StoreNames();
        var dates = (rep["dates"] as JsonArray)?.Select(d => d!.ToString()).ToArray() ?? [];
        var ciro = (rep["total"]?["ciro"] as JsonArray)?.Select(Num).ToArray() ?? [];
        var fis = (rep["total"]?["fis"] as JsonArray)?.Select(Num).ToArray() ?? [];

        var weather = new Dictionary<string, JsonNode>();
        foreach (var w in rep["weather"]?["days"] as JsonArray ?? new JsonArray())
            if (w?["date"]?.ToString() is { } d) weather[d] = w;

        var days = new JsonArray();
        for (int i = 0; i < dates.Length && i < ciro.Length; i++)
        {
            var day = new JsonObject
            {
                ["date"] = dates[i],
                ["weekday"] = DateTime.ParseExact(dates[i], "yyyy-MM-dd", CultureInfo.InvariantCulture).ToString("dddd", Tr),
                ["ciro"] = Math.Round(ciro[i]),
                ["fis"] = i < fis.Length ? fis[i] : 0
            };
            if (weather.TryGetValue(dates[i], out var w))
            {
                day["rainMm"] = w["rain"]?.DeepClone();
                day["tmax"] = w["tmax"]?.DeepClone();
            }
            days.Add(day);
        }

        var storeTotals = new List<(string Id, double Ciro, double Fis)>();
        var storeNode = rep["stores"] as JsonObject ?? new JsonObject();
        foreach (var kv in storeNode)
        {
            double c = (kv.Value?["ciro"] as JsonArray)?.Sum(Num) ?? 0;
            double f = (kv.Value?["fis"] as JsonArray)?.Sum(Num) ?? 0;
            if (c > 0) storeTotals.Add((kv.Key, c, f));
        }
        var storesArr = new JsonArray();
        foreach (var s in storeTotals.OrderByDescending(x => x.Ciro))
            storesArr.Add(new JsonObject { ["id"] = s.Id, ["name"] = names.GetValueOrDefault(s.Id, $"Mağaza {s.Id}"), ["ciro"] = Math.Round(s.Ciro), ["fis"] = s.Fis });

        var o = new JsonObject
        {
            ["from"] = rep["from"]?.DeepClone(), ["to"] = rep["to"]?.DeepClone(),
            ["totalCiro"] = Math.Round(ciro.Sum()), ["totalFis"] = fis.Sum(),
            ["days"] = days, ["stores"] = storesArr
        };

        if (!string.IsNullOrWhiteSpace(storeFilter))
        {
            var q = storeFilter.Trim();
            var hit = names.Where(kv => kv.Key.Equals(q, StringComparison.OrdinalIgnoreCase)
                                     || Tr.CompareInfo.IndexOf(kv.Value, q, CompareOptions.IgnoreCase) >= 0)
                           .Select(kv => kv.Key).Where(storeNode.ContainsKey).Take(3).ToList();
            var series = new JsonArray();
            foreach (var id in hit)
            {
                var ser = new JsonArray();
                var sc = storeNode[id]?["ciro"] as JsonArray ?? new JsonArray();
                var sf = storeNode[id]?["fis"] as JsonArray ?? new JsonArray();
                for (int i = 0; i < dates.Length && i < sc.Count; i++)
                    ser.Add(new JsonObject { ["date"] = dates[i], ["ciro"] = Math.Round(Num(sc[i])), ["fis"] = i < sf.Count ? Num(sf[i]) : 0 });
                series.Add(new JsonObject { ["id"] = id, ["name"] = names.GetValueOrDefault(id, id), ["daily"] = ser });
            }
            o["storeDaily"] = series;
            if (hit.Count == 0) o["storeDailyNote"] = "Bu ada uyan mağaza bulunamadı.";
        }
        return o;
    }

    private static JsonNode ReduceBulk(JsonNode b)
    {
        var o = new JsonObject();
        foreach (var k in new[] { "from", "to", "minAmount", "overallCiro", "overallFis", "totalAmount", "totalCount", "payments", "regions", "stores" })
            if (b[k] is JsonNode n) o[k] = n.DeepClone();
        var top = (b["sales"] as JsonArray ?? new JsonArray())
            .OrderByDescending(x => Num(x?["amount"])).Take(15)
            .Select(x => (JsonNode)new JsonObject
            {
                ["uuid"] = x!["uuid"]?.DeepClone(), ["receiptNo"] = x["receiptNo"]?.DeepClone(), ["invoiceNo"] = x["invoiceNo"]?.DeepClone(),
                ["at"] = x["at"]?.DeepClone(), ["store"] = x["store"]?.DeepClone(), ["kasa"] = x["kasa"]?.DeepClone(),
                ["cashier"] = x["cashier"]?.DeepClone(), ["customer"] = x["customer"]?.DeepClone(),
                ["amount"] = x["amount"]?.DeepClone(), ["discount"] = x["discount"]?.DeepClone(),
                ["methodName"] = x["methodName"]?.DeepClone(), ["itemCount"] = x["itemCount"]?.DeepClone()
            });
        o["topSales"] = new JsonArray(top.ToArray());
        return o;
    }
}
