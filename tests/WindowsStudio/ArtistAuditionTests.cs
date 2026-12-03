using System.Text.Json.Nodes;
using Xunit;

namespace YuEStudio;

public sealed class ArtistAuditionTests
{
    [Fact]
    public void AuditionRequestsUseFullQualityAndArtistProfile()
    {
        var artist = new ArtistEntry("lena", "LÉNA", "artist", "female", "Warm midrange", null, [], [], null);
        var request = ArtistAudition.Request(artist, "Option B", "Gentle onset");

        Assert.Equal("full", request["quality"]!.GetValue<string>());
        Assert.Contains("Warm midrange", request["style"]!.GetValue<string>());
        Assert.Equal("lena", request["artist_audition"]!["artist"]!.GetValue<string>());
    }

    [Theory]
    [InlineData("draft", 8, false)]
    [InlineData("full", 8, false)]
    [InlineData("full", 32, true)]
    public void OnlyFullAuditionsCanBeKept(string quality, int steps, bool accepted)
    {
        var result = new JsonObject { ["quality"] = quality, ["ode_steps"] = steps };

        if (accepted)
            ArtistAudition.RequireFull(result);
        else
            Assert.Throws<InvalidOperationException>(() => ArtistAudition.RequireFull(result));
    }
}
