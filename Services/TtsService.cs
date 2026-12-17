using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Security;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;

namespace FurpaOnline.Services;

/// <summary>
/// Asistanın sesli konuşması için Azure AI Speech (resmi REST API) ile kadın nöral Türkçe ses üretir.
/// SpeechKey tanımlı değilse devre dışıdır; ekran tarayıcının kendi sesine geri döner.
/// Aynı metin tekrar istenirse önbellekten verilir (maliyet ve gecikme düşer).
/// </summary>
public sealed class TtsService(IOptionsMonitor<FurpaOptions> options, ILogger<TtsService> log)
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(20) };
    private readonly ConcurrentDictionary<string, byte[]> _cache = new();
    private readonly ConcurrentQueue<string> _order = new();

    public bool Enabled => !string.IsNullOrWhiteSpace(options.CurrentValue.SpeechKey);
    public string Voice => string.IsNullOrWhiteSpace(options.CurrentValue.SpeechVoice) ? "tr-TR-EmelNeural" : options.CurrentValue.SpeechVoice;

    public async Task<byte[]?> SynthesizeAsync(string text, CancellationToken ct)
    {
        if (!Enabled || string.IsNullOrWhiteSpace(text)) return null;
        text = text.Trim();
        if (text.Length > 600) text = text[..600];

        var o = options.CurrentValue;
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Voice + "|" + text)));
        if (_cache.TryGetValue(key, out var hit)) return hit;

        var ssml = $"<speak version='1.0' xml:lang='tr-TR'><voice name='{SecurityElement.Escape(Voice)}'>" +
                   $"<prosody rate='0%'>{SecurityElement.Escape(text)}</prosody></voice></speak>";
        var region = string.IsNullOrWhiteSpace(o.SpeechRegion) ? "westeurope" : o.SpeechRegion.Trim();
        using var req = new HttpRequestMessage(HttpMethod.Post, $"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1")
        {
            Content = new StringContent(ssml, Encoding.UTF8, "application/ssml+xml")
        };
        req.Headers.Add("Ocp-Apim-Subscription-Key", o.SpeechKey.Trim());
        req.Headers.Add("X-Microsoft-OutputFormat", "audio-24khz-48kbitrate-mono-mp3");
        req.Headers.UserAgent.Add(new ProductInfoHeaderValue("FurpaOnline", "1.0"));

        try
        {
            using var resp = await Http.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode)
            {
                log.LogWarning("Azure Speech yanıtı: {Status}", (int)resp.StatusCode);
                return null;
            }
            var bytes = await resp.Content.ReadAsByteArrayAsync(ct);
            if (_cache.TryAdd(key, bytes))
            {
                _order.Enqueue(key);
                while (_order.Count > 300 && _order.TryDequeue(out var old)) _cache.TryRemove(old, out _);
            }
            return bytes;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            log.LogWarning(ex, "Azure Speech çağrısı başarısız.");
            return null;
        }
    }
}
