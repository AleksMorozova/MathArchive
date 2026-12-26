using MathArchive.Application.Ai;
using MathArchive.Infrastructure.Ai;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;

namespace MathArchive.Application.Tests;

public sealed class OpenAiTariffTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private static OpenAiTariff Text(string model = "gpt-4o-mini") => new()
    {
        Model = model, Version = "v1", Operation = OpenAiOperation.Responses, EffectiveFrom = Epoch,
        Input = 0.15m, CachedInput = 0.075m, Output = 0.60m
    };
    private static OpenAiUsageCostCalculator Engine(params OpenAiTariff[] tariffs) =>
        new(Options.Create(new OpenAiOptions { Tariffs = tariffs }));

    [Fact]
    public void Cached_and_reasoning_subsets_are_charged_once_and_savings_are_estimated()
    {
        var tariff = Text();
        var price = OpenAiUsageCostCalculator.PriceObserved(tariff, tariff.Operation,
            new(2000, 500, 2500, Details: new(CachedInput: 1500, Reasoning: 200)));
        Assert.Equal(0.00048750m, price.CostUsd);
        Assert.Equal(0.00011250m, price.CacheSavingsUsd);
        Assert.Equal(new[] { 500, 1500, 500 }, price.Lines.Select(l => l.Tokens));
        Assert.Equal(0.00060000m, OpenAiUsageCostCalculator.Reserve(tariff, 2000, 500));
    }

    [Fact]
    public void Embeddings_and_image_edits_use_different_dimensions()
    {
        var embedding = new OpenAiTariff { Operation = OpenAiOperation.Embeddings, Input = 0.02m };
        Assert.Equal(0.00003000m, OpenAiUsageCostCalculator.PriceObserved(embedding, embedding.Operation, new(1500, 0, 1500)).CostUsd);
        var image = new OpenAiTariff { Operation = OpenAiOperation.ImageEdits, Input = 5m, ImageInput = 8m, ImageOutput = 30m };
        var result = OpenAiUsageCostCalculator.PriceObserved(image, image.Operation,
            new(1000, 800, 1800, Details: new(TextInput: 200, ImageInput: 800, TextOutput: 0, ImageOutput: 800)));
        Assert.Equal(0.03140000m, result.CostUsd);
        Assert.Null(result.CacheSavingsUsd);
        Assert.Equal("MissingUsage", OpenAiUsageCostCalculator.PriceObserved(image, image.Operation, new(1000, 800)).Status);
        Assert.Equal("MissingTariff", OpenAiUsageCostCalculator.PriceObserved(image, image.Operation,
            new(1000, 800, Details: new(TextInput: 200, ImageInput: 800, TextOutput: 1, ImageOutput: 799))).Status);
    }

    [Theory]
    [InlineData(-1, 10, 0, 0, "InvalidUsage")]
    [InlineData(2, 10, 3, 0, "InvalidUsage")]
    [InlineData(2, 10, 0, 11, "InvalidUsage")]
    [InlineData(2, 10, null, 0, "MissingUsage")]
    [InlineData(2, null, 0, 0, "MissingUsage")]
    public void Inconsistent_or_missing_dimensions_are_never_priced(int? input, int? output, int? cache, int? reasoning, string status)
    {
        var result = OpenAiUsageCostCalculator.PriceObserved(Text(), OpenAiOperation.Responses,
            new(input, output, Details: new(CachedInput: cache, Reasoning: reasoning)));
        Assert.Equal(status, result.Status);
        Assert.Null(result.CostUsd);
    }

    [Fact]
    public void Zero_is_known_and_reservation_rounds_up_while_settlement_uses_ties_to_even()
    {
        var tariff = Text() with { Input = 0.005m, CachedInput = null };
        var zero = OpenAiUsageCostCalculator.PriceObserved(tariff, tariff.Operation, new(0, 0, 0));
        Assert.Equal(0m, zero.CostUsd);
        Assert.Equal(0.00000001m, OpenAiUsageCostCalculator.Reserve(tariff, 1, 0));
        var distinct = OpenAiUsageCostCalculator.PriceObserved(tariff, tariff.Operation, new(3, 0, 3, Details: new(CachedInput: 0)));
        Assert.Equal(0.00000002m, distinct.CostUsd);
    }

    [Fact]
    public void Registry_uses_half_open_dates_resolves_aliases_and_keeps_the_dispatch_price()
    {
        var first = Text() with { EffectiveTo = Epoch.AddDays(1) };
        var second = Text() with { Version = "v2", EffectiveFrom = Epoch.AddDays(1), Output = 1.20m };
        var other = Text("gpt-4.1-mini") with { Version = "other", Output = 1.60m };
        var settings = new OpenAiOptions { Tariffs = [first, second, other], ModelAliases = new() { ["configured-alias"] = first.Model } };
        OpenAiUsageCostCalculator.ValidateRegistry(settings);
        var engine = new OpenAiUsageCostCalculator(Options.Create(settings));
        Assert.Equal(first, engine.Resolve("CONFIGURED-ALIAS", first.Operation, Epoch));
        Assert.Equal(second, engine.Resolve(first.Model, first.Operation, Epoch.AddDays(1)));
        Assert.Null(engine.Resolve(first.Model, first.Operation, Epoch.AddSeconds(-1)));
        Assert.Null(engine.Resolve(first.Model, OpenAiOperation.ImageEdits, Epoch));
        var quote = new AiPriceQuote(Epoch, first, 0.000075m);
        var observed = new ObservedAiUsage(100, 100, ReturnedModel: other.Model, Details: new(CachedInput: 0));
        var result = engine.Price(quote, first.Operation, first.Model, observed);
        Assert.Equal(other, result.Tariff);
        Assert.Equal(0.00017500m, result.CostUsd);
        Assert.True(result.ExceededReservation);
        Assert.Equal(first, engine.Price(quote, first.Operation, first.Model, observed with { ReturnedModel = null }).Tariff);
        Assert.Equal("ModelMismatch", engine.Price(quote, first.Operation, first.Model, observed with { ReturnedModel = "unknown" }).Status);
        Assert.Equal(result, OpenAiUsageCostCalculator.PriceObserved(result.Tariff, first.Operation, observed, quote.ReservedUsd)
            with { Lines = result.Lines });
    }

    [Fact]
    public void Deployment_configuration_binds_typed_tariffs_and_preserves_root_rate_precedence()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["OpenAI:Tariffs:0:Model"] = "gpt-image-2",
            ["OpenAI:Tariffs:0:Operation"] = "ImageEdits",
            ["OpenAI:Tariffs:0:Version"] = "configured",
            ["OpenAI:Tariffs:0:EffectiveFrom"] = "2026-01-01T00:00:00Z",
            ["OpenAI:Tariffs:0:Input"] = "5",
            ["OpenAI:Tariffs:0:ImageInput"] = "8",
            ["OpenAI:Tariffs:0:ImageOutput"] = "30",
            ["OpenAI:Pricing:gpt-4o-mini:InputPerMillionTokensUsd"] = "1",
            ["OpenAI:ModelAliases:gpt-4o-mini-2024-07-18"] = "gpt-4o-mini",
            ["Pricing:gpt-4o-mini:InputPerMillionTokensUsd"] = "0.15",
            ["Pricing:gpt-4o-mini:CachedInputPerMillionTokensUsd"] = "0.075",
            ["Pricing:gpt-4o-mini:OutputPerMillionTokensUsd"] = "0.60"
        }).Build();
        var options = config.GetSection("OpenAI").Get<OpenAiOptions>()!;
        OpenAiPricingConfiguration.ApplyRootPricing(config, options);
        OpenAiUsageCostCalculator.ValidateRegistry(options);
        var engine = new OpenAiUsageCostCalculator(Options.Create(options));
        Assert.Equal(30m, engine.Resolve("gpt-image-2", OpenAiOperation.ImageEdits, Epoch)!.ImageOutput);
        var legacy = engine.Resolve("gpt-4o-mini-2024-07-18", OpenAiOperation.Responses, Epoch);
        Assert.Equal(0.15m, legacy!.Input);
        Assert.Equal(0.075m, legacy.CachedInput);
    }

    [Fact]
    public void Rejects_overlaps_invalid_units_alias_chains_and_absent_rates()
    {
        var t = Text();
        Assert.Throws<InvalidOperationException>(() => OpenAiUsageCostCalculator.ValidateRegistry(
            new OpenAiOptions { Tariffs = [t, t with { Version = "v2" }] }));
        foreach (var invalid in new[] { t with { Unit = "PerImage" }, t with { Currency = "EUR" },
            t with { Input = -1 }, t with { Output = null }, t with { EffectiveTo = Epoch } })
            Assert.Throws<InvalidOperationException>(() => OpenAiUsageCostCalculator.ValidateRegistry(new OpenAiOptions { Tariffs = [invalid] }));
        Assert.Throws<InvalidOperationException>(() => OpenAiUsageCostCalculator.ValidateRegistry(new OpenAiOptions
        {
            Tariffs = [t], ModelAliases = new() { ["first"] = "second", ["second"] = t.Model }
        }));
    }
}
