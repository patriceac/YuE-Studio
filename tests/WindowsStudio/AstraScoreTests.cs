using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace YuEStudio;

public sealed class AstraScoreTests
{
    private const string NativeAbc = "X:1\nT:\nM:4/4\nL:1/32\nQ:1/4=88\n" +
        "V: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"\n" +
        "V: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"\nK:G\n" +
        "V: Vocal\n\"G\"G32|\nV: Ins\nZ|";

    [Fact]
    public async Task ComposeSendsPinnedResponsesPayloadAndReturnsNativeAbc()
    {
        var handler = new FakeHandler(CompletedResponse(NativeAbc));
        using var client = new HttpClient(handler);
        var request = new JsonObject
        {
            ["prompt"] = "Write a memorable chorus",
            ["style"] = "indie folk",
            ["lyrics"] = "Light comes through the window",
            ["abc"] = "",
            ["maxSeconds"] = 40,
            ["instrumental"] = false
        };

        var result = await AstraScore.ComposeAsync(client, "test-key-do-not-send-in-body", request, CancellationToken.None);

        Assert.Equal(NativeAbc, result);
        Assert.Equal("https://api.openai.com/v1/responses", handler.Uri?.ToString());
        Assert.Equal("Bearer", handler.AuthorizationScheme);
        Assert.Equal("test-key-do-not-send-in-body", handler.AuthorizationParameter);
        Assert.DoesNotContain("test-key-do-not-send-in-body", handler.Body);
        using var payload = JsonDocument.Parse(handler.Body!);
        var root = payload.RootElement;
        Assert.Equal("gpt-6.3-astra", root.GetProperty("model").GetString());
        Assert.Equal("max", root.GetProperty("reasoning").GetProperty("effort").GetString());
        Assert.False(root.GetProperty("store").GetBoolean());
        Assert.Empty(root.GetProperty("tools").EnumerateArray());
        var input = root.GetProperty("input");
        Assert.Contains("indie folk", input[1].GetProperty("content").GetString());
        Assert.Contains("Light comes through the window", input[1].GetProperty("content").GetString());
    }

    [Theory]
    [MemberData(nameof(GeneratedAbcVariants))]
    public async Task ComposePinsGeneratedTitleAndAcceptsOutputStartingAtMeter(string generatedAbc)
    {
        var handler = new FakeHandler(CompletedResponse(generatedAbc));
        using var client = new HttpClient(handler);
        var request = new JsonObject { ["abc"] = "", ["maxSeconds"] = 40 };

        var result = await AstraScore.ComposeAsync(client, "test-key", request, CancellationToken.None);

        Assert.Equal(NativeAbc, result);
    }

    public static IEnumerable<object[]> GeneratedAbcVariants()
    {
        var body = NativeAbc[NativeAbc.IndexOf("M:", StringComparison.Ordinal)..].TrimEnd('\n');
        var lines = body.Split('\n').Select(line => line + "  ");
        var crlf = string.Join("\r\n", lines) + "\r\n";
        yield return new object[] { "```abc\r\nX:1\r\nT:Sing with me\r\n" + crlf + "```   " };
        yield return new object[] { crlf };
    }

    [Fact]
    public async Task SelectionIsPassedAsAnEndExclusiveBarClip()
    {
        var handler = new FakeHandler(CompletedResponse(NativeAbc));
        using var client = new HttpClient(handler);
        var source = NativeAbc.Replace("G32|", "G32|A32|B32|", StringComparison.Ordinal)
            .Replace("V: Ins\nZ|", "V: Ins\nZ3|", StringComparison.Ordinal);
        var request = new JsonObject
        {
            ["prompt"] = "Reharmonize the selected phrase",
            ["style"] = "jazz",
            ["lyrics"] = "",
            ["abc"] = source,
            ["maxSeconds"] = 20,
            ["instrumental"] = false,
            ["start"] = 1,
            ["end"] = 3
        };

        await AstraScore.ComposeAsync(client, "test-key", request, CancellationToken.None);

        using var payload = JsonDocument.Parse(handler.Body!);
        var userContent = payload.RootElement.GetProperty("input")[1].GetProperty("content").GetString();
        using var input = JsonDocument.Parse(userContent!);
        Assert.Equal(1, input.RootElement.GetProperty("start").GetInt32());
        Assert.Equal(3, input.RootElement.GetProperty("end").GetInt32());
        Assert.Contains("exactly end-start bars", payload.RootElement.GetProperty("input")[0].GetProperty("content").GetString());
        Assert.Equal(source, input.RootElement.GetProperty("abc").GetString());
    }

    [Fact]
    public async Task QuotaErrorsAreHelpfulAndDoNotExposeServiceText()
    {
        var handler = new FakeHandler(new HttpResponseMessage(HttpStatusCode.TooManyRequests)
        {
            Content = new StringContent("{\"error\":{\"type\":\"insufficient_quota\",\"message\":\"raw private server detail\"}}")
        });
        using var client = new HttpClient(handler);
        var request = new JsonObject { ["abc"] = "", ["maxSeconds"] = 30 };

        var malformedKey = await Assert.ThrowsAsync<InvalidOperationException>(
            () => AstraScore.ComposeAsync(client, "private\r\ncredential", request, CancellationToken.None));
        Assert.Contains("malformed", malformedKey.Message);
        Assert.DoesNotContain("private", malformedKey.Message);
        Assert.Null(handler.Uri);

        var error = await Assert.ThrowsAsync<InvalidOperationException>(
            () => AstraScore.ComposeAsync(client, "test-key", request, CancellationToken.None));

        Assert.Equal("The OpenAI API account has no available quota. Check its billing or credits.", error.Message);
        Assert.DoesNotContain("raw private server detail", error.Message);
        Assert.DoesNotContain("test-key", error.Message);
    }

    private static HttpResponseMessage CompletedResponse(string abc) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(JsonSerializer.Serialize(new
        {
            status = "completed",
            output = new[]
            {
                new
                {
                    type = "message",
                    role = "assistant",
                    content = new[] { new { type = "output_text", text = abc } }
                }
            }
        }))
    };

    private sealed class FakeHandler(HttpResponseMessage response) : HttpMessageHandler
    {
        public Uri? Uri { get; private set; }
        public string? AuthorizationScheme { get; private set; }
        public string? AuthorizationParameter { get; private set; }
        public string? Body { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Uri = request.RequestUri;
            AuthorizationScheme = request.Headers.Authorization?.Scheme;
            AuthorizationParameter = request.Headers.Authorization?.Parameter;
            Body = await request.Content!.ReadAsStringAsync(cancellationToken);
            return response;
        }
    }
}
