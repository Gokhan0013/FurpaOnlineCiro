using System.Collections.Concurrent;
using System.Data;
using System.Globalization;
using System.Text.Json;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Options;

namespace FurpaOnline.Services;

/// <summary>
/// Canlı ve tarihsel en çok satan ürünler + Mikro reyon/ana grup dağılımı.
/// Sadece READ UNCOMMITTED / WITH (NOLOCK) SELECT sorguları çalıştırır.
/// </summary>
public sealed class ProductService(
    IOptionsMonitor<FurpaOptions> options,
    ILogger<ProductService> log)
{
    private readonly SemaphoreSlim _gate = new(2, 2);
    private readonly SemaphoreSlim _catGate = new(1, 1);
    private readonly ConcurrentDictionary<string, (DateTime At, string Json)> _cache = new();
    private (DateTime At, Dictionary<string, string> Map)? _catCache;

    public async Task<string> GetJsonAsync(DateTime from, DateTime to, string? search, CancellationToken ct)
    {
        var today = DateTime.Now.Date;
        search = string.IsNullOrWhiteSpace(search) ? null : search.Trim();
        var key = $"{from:yyyy-MM-dd}_{to:yyyy-MM-dd}|{search?.ToLowerInvariant()}";
        var ttl = to.Date >= today ? TimeSpan.FromSeconds(30) : TimeSpan.FromMinutes(15);
        if (_cache.TryGetValue(key, out var hit) && DateTime.UtcNow - hit.At < ttl)
            return hit.Json;

        await _gate.WaitAsync(ct);
        try
        {
            if (_cache.TryGetValue(key, out hit) && DateTime.UtcNow - hit.At < ttl)
                return hit.Json;

            var catMap = await GetCategoryMapAsync(ct);
            var o = options.CurrentValue;
            var excluded = o.ExcludedMarkets
                .Select(m => m.Trim())
                .Where(m => m.Length > 0)
                .Select(m => m.Replace("'", "''"))
                .ToList();
            string marketExcl = excluded.Count == 0
                ? ""
                : $" AND r.market_id NOT IN ({string.Join(",", excluded.Select(m => $"'{m}'"))})";

            var rows = new List<(string Code, string Name, double Amount, double Qty, int FisCount)>();
            string sql = $@"
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
DECLARE @start int, @end int;
SELECT @start = MIN(id), @end = MAX(id)
FROM received_sales WITH (NOLOCK)
WHERE received_at >= @from AND received_at < @to;

IF @start IS NOT NULL AND @end IS NOT NULL
BEGIN
    SELECT ISNULL(si.inventory_code, ''),
           ISNULL(MAX(si.inventory_name), ''),
           SUM(ISNULL(si.total_price, 0)),
           SUM(CAST(ISNULL(si.quantity, 0) AS float)),
           COUNT(DISTINCT si.sale_uuid)
    FROM sale_items si WITH (NOLOCK)
    JOIN received_sales r WITH (NOLOCK) ON r.uuid = si.sale_uuid
    WHERE r.id BETWEEN @start AND @end
      AND r.received_at >= @from AND r.received_at < @to
      AND r.status = '4'
      AND r.deleted_at IS NULL
      AND ISNULL(CAST(r.is_refund AS int), 0) = 0
      AND si.deleted_at IS NULL
      {marketExcl}
    GROUP BY si.inventory_code;
END";

            await using (var c = new SqlConnection(o.ShopigoConnection))
            {
                await c.OpenAsync(ct);
                await using var cmd = new SqlCommand(sql, c) { CommandTimeout = 120 };
                cmd.Parameters.Add("@from", SqlDbType.DateTime2).Value = from.Date;
                cmd.Parameters.Add("@to", SqlDbType.DateTime2).Value = to.Date.AddDays(1);
                await using var r = await cmd.ExecuteReaderAsync(ct);
                while (await r.ReadAsync(ct))
                {
                    var code = r.GetString(0).Trim();
                    var name = r.GetString(1).Trim();
                    if (string.IsNullOrEmpty(name)) name = code;
                    double amt = r.IsDBNull(2) ? 0 : r.GetDouble(2);
                    double qty = r.IsDBNull(3) ? 0 : r.GetDouble(3);
                    int fis = r.IsDBNull(4) ? 0 : r.GetInt32(4);
                    if (amt <= 0 && qty <= 0) continue;
                    rows.Add((code, name, amt, qty, fis));
                }
            }

            double totalAmount = rows.Sum(x => x.Amount);
            double totalQty = rows.Sum(x => x.Qty);

            var catAgg = new Dictionary<string, (double Amount, double Qty, int Products)>(StringComparer.OrdinalIgnoreCase);
            var enriched = rows.Select(x =>
            {
                var cat = !string.IsNullOrEmpty(x.Code) && catMap.TryGetValue(x.Code, out var cn)
                    ? cn
                    : "Diğer";
                catAgg.TryGetValue(cat, out var cur);
                catAgg[cat] = (cur.Amount + x.Amount, cur.Qty + x.Qty, cur.Products + 1);
                return new
                {
                    code = x.Code,
                    name = x.Name,
                    category = cat,
                    amount = Math.Round(x.Amount, 2),
                    qty = Math.Round(x.Qty, 2),
                    fisCount = x.FisCount
                };
            }).ToList();

            var categories = catAgg
                .OrderByDescending(kv => kv.Value.Amount)
                .Select(kv => new
                {
                    name = kv.Key,
                    amount = Math.Round(kv.Value.Amount, 2),
                    qty = Math.Round(kv.Value.Qty, 2),
                    products = kv.Value.Products,
                    share = totalAmount > 0 ? Math.Round(kv.Value.Amount / totalAmount * 100, 1) : 0
                })
                .ToList();

            var trCmp = CultureInfo.GetCultureInfo("tr-TR").CompareInfo;
            var matched = search is null
                ? enriched
                : enriched.Where(x => trCmp.IndexOf(x.name, search, CompareOptions.IgnoreCase) >= 0
                                   || trCmp.IndexOf(x.category, search, CompareOptions.IgnoreCase) >= 0
                                   || x.code.Equals(search, StringComparison.OrdinalIgnoreCase)).ToList();
            var topByAmount = matched.OrderByDescending(x => x.amount).Take(30).ToList();
            var topByQty = matched.OrderByDescending(x => x.qty).Take(30).ToList();

            var payload = new
            {
                ok = true,
                from = from.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                to = to.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                totalAmount = Math.Round(totalAmount, 2),
                totalQty = Math.Round(totalQty, 2),
                productCount = enriched.Count,
                search,
                searchCount = matched.Count,
                searchAmount = Math.Round(matched.Sum(x => x.amount), 2),
                searchQty = Math.Round(matched.Sum(x => x.qty), 2),
                categories,
                topByAmount,
                topByQty
            };

            var json = JsonSerializer.Serialize(payload, LiveState.Json);
            _cache[key] = (DateTime.UtcNow, json);
            return json;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<Dictionary<string, string>> GetCategoryMapAsync(CancellationToken ct)
    {
        if (_catCache is { } hit && DateTime.UtcNow - hit.At < TimeSpan.FromMinutes(30))
            return hit.Map;

        await _catGate.WaitAsync(ct);
        try
        {
            if (_catCache is { } hit2 && DateTime.UtcNow - hit2.At < TimeSpan.FromMinutes(30))
                return hit2.Map;

            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var cs = options.CurrentValue.MikroConnection;
            if (!string.IsNullOrWhiteSpace(cs))
            {
                try
                {
                    await using var c = new SqlConnection(cs);
                    await c.OpenAsync(ct);
                    const string sql = @"
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
SELECT LTRIM(RTRIM(s.sto_kod)), ISNULL(NULLIF(LTRIM(RTRIM(g.san_isim)), ''), 'Diğer')
FROM STOKLAR s WITH (NOLOCK)
LEFT JOIN STOK_ANA_GRUPLARI g WITH (NOLOCK) ON g.san_kod = s.sto_anagrup_kod
WHERE s.sto_kod IS NOT NULL;";
                    await using var cmd = new SqlCommand(sql, c) { CommandTimeout = 30 };
                    await using var r = await cmd.ExecuteReaderAsync(ct);
                    while (await r.ReadAsync(ct))
                    {
                        var k = r.GetString(0);
                        var v = r.GetString(1);
                        if (!string.IsNullOrEmpty(k)) map[k] = v;
                    }
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    log.LogWarning(ex, "Mikro stok ana grupları okunamadı.");
                }
            }
            _catCache = (DateTime.UtcNow, map);
            return map;
        }
        finally
        {
            _catGate.Release();
        }
    }
}
