using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace YuEStudio;

internal static class AstraScore
{
    private static readonly Uri Endpoint = new("https://api.openai.com/v1/responses");
    private const string Model = "gpt-6.3-astra";
    private const string SystemPrompt = """
        Write compelling, musically intentional YuE Studio scores. Return only raw ABC, no markdown or prose. Start at the meter (M:). Studio adds X:1 and a blank T: automatically. Copy the two V: definitions and voice labels exactly as shown. Choose a suitable meter, key and tempo:
        M:4/4
        L:1/32
        Q:1/4=88
        V: Vocal clef=treble name="Vocal Melody" snm="Vocal"
        V: Ins clef=treble name="Ins Melody" snm="Inst."
        K:G
        % verse
        V: Vocal
        "Gmaj7"B8d8"Am7"c8A8|"D7"F16"G"G16|
        V: Ins
        Z2|
        Use two monophonic melody lines, Vocal then Ins, with equal bar counts and exact meter. Each voice group has 1–4 bars; do not put blank lines in the score. Put supported quoted chord symbols only in Vocal (major, m, dim, aug, 7, maj7, m7, dim7, m7b5, sus4, sus2, 6, m6, 7sus4, m(maj7), optional slash bass). No stacked notes, piano voicings, lyric directives, repeats, tuplets, grace notes, or decorations. Use standard major/minor keys, explicit fractional meters, L:1/<power of two>, integer Q:1/4=<BPM>, and note lengths 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, or 48. Fill every bar exactly and end each music line with |. Z/Z2/Z3/Z4 denotes full-bar rests. Keep key/meter changes synchronized in both voices.

        Compose a memorable, singable melody with clear phrase shapes, purposeful repetition and contrast, natural rests, and coherent harmony. Match lyric stress and line breaks. Give Ins a complementary hook, answer, or solo. If instrumental is true, rest Vocal and put the lead theme in Ins. Follow the style and prompt, and keep the total duration at or below maxSeconds when supplied.

        If start/end are supplied, interpret them as zero-based, end-exclusive indices across expanded Vocal bars (Z2 counts as two bars). Return a standalone clip with exactly end-start bars in both voices and no surrounding bars; preserve the selected bars' duration, tempo, unit length, meter, key and local changes. Otherwise, revise the whole nonempty abc or compose a new score when abc is empty. Follow the provided request fields and return ABC only.
        """;

    internal static async Task<string> ComposeAsync(HttpClient client, string apiKey, JsonObject request, CancellationToken token)
    {
        ArgumentNullException.ThrowIfNull(client);
        ArgumentNullException.ThrowIfNull(request);
        if (string.IsNullOrWhiteSpace(apiKey)) throw new ArgumentException("The Astra API key is missing.", nameof(apiKey));

        var input = new JsonObject();
        foreach (var name in new[] { "prompt", "style", "lyrics", "abc", "maxSeconds", "instrumental", "start", "end" })
            if (request.TryGetPropertyValue(name, out var value)) input[name] = value?.DeepClone();
        var start = request["start"];
        var end = request["end"];
        if (request.ContainsKey("start") != request.ContainsKey("end") ||
            (request.ContainsKey("start") &&
             (input["abc"] is not JsonValue abc || !abc.TryGetValue<string>(out var source) || string.IsNullOrWhiteSpace(source) ||
              start is not JsonValue s || !s.TryGetValue<int>(out var first) || first < 0 ||
              end is not JsonValue e || !e.TryGetValue<int>(out var last) || last <= first)))
            throw new ArgumentException("A score selection needs an existing ABC score and a non-empty zero-based start/end bar range.", nameof(request));

        var payload = new JsonObject
        {
            ["model"] = Model,
            ["reasoning"] = new JsonObject { ["effort"] = "max" },
            ["store"] = false,
            ["tools"] = new JsonArray(),
            ["input"] = new JsonArray
            {
                new JsonObject { ["role"] = "system", ["content"] = SystemPrompt },
                new JsonObject { ["role"] = "user", ["content"] = input.ToJsonString() }
            }
        };

        try
        {
            using var message = new HttpRequestMessage(HttpMethod.Post, Endpoint);
            message.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
            message.Content = new StringContent(payload.ToJsonString(), Encoding.UTF8, "application/json");
            using var response = await client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
            var body = await response.Content.ReadAsStringAsync(token).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode) throw ApiFailure(response.StatusCode, body);

            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            var status = Text(root, "status");
            if (status == "incomplete")
            {
                var reason = root.TryGetProperty("incomplete_details", out var details) ? Text(details, "reason") : null;
                throw new InvalidOperationException(reason == "max_output_tokens"
                    ? "The score response was cut off. Shorten the request and try again."
                    : "Astra could not finish the score response. Try again with a shorter request.");
            }
            if (status == "failed") throw ApiFailure(HttpStatusCode.BadRequest, body);
            if (status != "completed") throw new InvalidOperationException("Astra returned an unexpected score response. Try again.");

            var output = new StringBuilder();
            if (root.TryGetProperty("output", out var items) && items.ValueKind == JsonValueKind.Array)
                foreach (var item in items.EnumerateArray())
                    if (Text(item, "type") == "message" && Text(item, "role") == "assistant" &&
                        item.TryGetProperty("content", out var parts) && parts.ValueKind == JsonValueKind.Array)
                        foreach (var part in parts.EnumerateArray())
                        {
                            if (Text(part, "type") == "refusal") throw new InvalidOperationException("Astra couldn't create a score for that request.");
                            if (Text(part, "type") == "output_text" && part.TryGetProperty("text", out var text) && text.ValueKind == JsonValueKind.String)
                                output.Append(text.GetString());
                        }

            var abcText = output.ToString().Trim();
            if (abcText.StartsWith("```", StringComparison.Ordinal))
            {
                var firstLine = abcText.IndexOf('\n');
                var closing = abcText.LastIndexOf("```", StringComparison.Ordinal);
                if (firstLine >= 0 && closing > firstLine) abcText = abcText[(firstLine + 1)..closing];
            }
            if (abcText.Contains(apiKey, StringComparison.Ordinal)) throw new InvalidOperationException("Astra returned content that could expose a secret, so the score was discarded.");
            // Studio owns the tune number and title. Keep all musical fields for native validation.
            var lines = abcText.Replace('\r', '\n').Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
            int meter = Array.FindIndex(lines, line => line.StartsWith("M:", StringComparison.Ordinal));
            if (meter < 0) throw new InvalidOperationException("Astra returned a score without a meter. Try again.");
            return "X:1\nT:\n" + string.Join("\n", lines, meter, lines.Length - meter);
        }
        catch (OperationCanceledException ex) when (token.IsCancellationRequested)
        {
            throw new OperationCanceledException("Score generation was canceled.", ex, token);
        }
        catch (OperationCanceledException) { throw new InvalidOperationException("The score request timed out. Try again."); }
        catch (FormatException) { throw new InvalidOperationException("The stored API key is malformed. Replace it in secure settings."); }
        catch (HttpRequestException) { throw new InvalidOperationException("Astra could not be reached. Check the connection and try again."); }
        catch (JsonException) { throw new InvalidOperationException("Astra returned an unreadable score response. Try again."); }
    }

    private static InvalidOperationException ApiFailure(HttpStatusCode status, string body)
    {
        string? code = null, type = null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var error)) { code = Text(error, "code"); type = Text(error, "type"); }
        }
        catch (JsonException) { }
        if (code is "insufficient_quota" or "billing_hard_limit_reached" || type == "insufficient_quota")
            return new("The OpenAI API account has no available quota. Check its billing or credits.");
        if (code is "model_not_found" or "model_access_denied" || status is HttpStatusCode.NotFound or HttpStatusCode.Forbidden)
            return new("The configured Astra model is unavailable to this API account.");
        if (status == HttpStatusCode.TooManyRequests) return new("Astra is receiving too many requests. Wait a little and try again.");
        if (status == HttpStatusCode.Unauthorized) return new("Astra could not authenticate. Check the securely stored API key.");
        if ((int)status >= 500) return new("The Astra service is temporarily unavailable. Try again shortly.");
        return new("Astra rejected the score request. Review the request and try again.");
    }

    private static string? Text(JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
