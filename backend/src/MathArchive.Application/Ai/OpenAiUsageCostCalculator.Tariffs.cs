namespace MathArchive.Application.Ai;

public sealed partial class OpenAiUsageCostCalculator
{
    private const decimal Million = 1_000_000m;
    private static readonly StringComparer ModelComparer = StringComparer.OrdinalIgnoreCase;

    public static void ValidateRegistry(OpenAiOptions settings)
    {
        foreach (var group in settings.Tariffs.GroupBy(t => (t.Model.ToUpperInvariant(), t.Operation)))
        {
            if (!ValidSchedule(group))
                throw new InvalidOperationException($"Invalid or ambiguous OpenAI tariffs for '{group.Key.Item1}/{group.Key.Operation}'.");
        }

        var aliases = new HashSet<string>(ModelComparer);
        foreach (var (alias, model) in settings.ModelAliases)
        {
            if (string.IsNullOrWhiteSpace(alias) || alias != alias.Trim() || string.IsNullOrWhiteSpace(model) ||
                model != model.Trim() || !aliases.Add(alias) || settings.ModelAliases.Keys.Contains(model, ModelComparer) ||
                (!settings.Tariffs.Any(t => ModelComparer.Equals(t.Model, model)) && !settings.Pricing.Keys.Contains(model, ModelComparer)))
                throw new InvalidOperationException($"Invalid OpenAI model alias '{alias}'.");
        }
    }

    private static bool ValidSchedule(IEnumerable<OpenAiTariff> tariffs)
    {
        OpenAiTariff? previous = null;
        var versions = new HashSet<string>(StringComparer.Ordinal);
        foreach (var tariff in tariffs.OrderBy(t => t.EffectiveFrom))
        {
            if (string.IsNullOrWhiteSpace(tariff.Model) || tariff.Model != tariff.Model.Trim() ||
                string.IsNullOrWhiteSpace(tariff.Version) || !Enum.IsDefined(tariff.Operation) ||
                tariff.Provider != "OpenAI" || tariff.Currency != "USD" || tariff.Unit != "PerMillionTokens" ||
                tariff.EffectiveFrom is null || tariff.EffectiveTo <= tariff.EffectiveFrom ||
                new[] { tariff.Input, tariff.Output, tariff.CachedInput, tariff.ImageInput, tariff.ImageOutput }
                    .Any(rate => rate is < 0 or > 1_000_000m) ||
                !HasRequiredRates(tariff) || !versions.Add(tariff.Version) ||
                (previous is not null && (previous.EffectiveTo is null || previous.EffectiveTo > tariff.EffectiveFrom)))
                return false;
            previous = tariff;
        }
        return true;
    }

    private static bool HasRequiredRates(OpenAiTariff t) => t.Input is > 0 && (t.Operation switch
    {
        OpenAiOperation.Responses => t.Output is > 0 && (t.CachedInput is null || t.CachedInput <= t.Input) &&
            t.ImageInput is null && t.ImageOutput is null,
        OpenAiOperation.Embeddings => t.Output is null or 0 && t.CachedInput is null &&
            t.ImageInput is null && t.ImageOutput is null,
        OpenAiOperation.ImageEdits => t.ImageInput is > 0 && t.ImageOutput is > 0 && t.CachedInput is null,
        _ => false
    });

    public OpenAiTariff? Resolve(string model, OpenAiOperation operation, DateTimeOffset at)
    {
        var key = model.Trim();
        if (key.Length == 0) return null;
        var tariff = ResolveExact(key, operation, at, out var configured);
        if (configured) return tariff;
        var aliases = options.Value.ModelAliases;
        var matches = aliases.Where(x => ModelComparer.Equals(x.Key, key)).ToArray();
        if (matches.Length != 1) return null;
        var alias = matches[0].Value;
        return string.IsNullOrWhiteSpace(alias) || alias != alias.Trim() || aliases.Keys.Contains(alias, ModelComparer)
            ? null : ResolveExact(alias, operation, at, out _);
    }

    private OpenAiTariff? ResolveExact(string model, OpenAiOperation operation, DateTimeOffset at, out bool configured)
    {
        var versions = options.Value.Tariffs.Where(t => t.Operation == operation && ModelComparer.Equals(t.Model, model)).ToArray();
        configured = versions.Length > 0;
        if (configured)
            return ValidSchedule(versions)
                ? versions.SingleOrDefault(t => t.EffectiveFrom <= at && (t.EffectiveTo is null || at < t.EffectiveTo))
                : null;

        var legacy = GetPricing(model);
        if (legacy is null || operation == OpenAiOperation.ImageEdits || legacy.InputPerMillionTokensUsd > 1_000_000m ||
            legacy.OutputPerMillionTokensUsd is < 0 or > 1_000_000m || legacy.CachedInputPerMillionTokensUsd < 0) return null;
        var tariff = new OpenAiTariff
        {
            Model = model, Operation = operation, Version = "legacy-config",
            Input = legacy.InputPerMillionTokensUsd,
            CachedInput = operation == OpenAiOperation.Responses ? legacy.CachedInputPerMillionTokensUsd : null,
            Output = operation == OpenAiOperation.Embeddings ? null : legacy.OutputPerMillionTokensUsd
        };
        configured = HasRequiredRates(tariff);
        return configured ? tariff : null;
    }

    public static decimal? Reserve(OpenAiTariff? tariff, int input, int output)
    {
        if (tariff is null || input < 0 || output < 0) return null;
        var inputRate = tariff.Input!.Value;
        var outputRate = tariff.Output ?? 0;
        if (tariff.Operation == OpenAiOperation.ImageEdits)
        {
            inputRate = Math.Max(inputRate, tariff.ImageInput!.Value);
            outputRate = Math.Max(outputRate, tariff.ImageOutput!.Value);
        }
        if (output > 0 && outputRate == 0) return null;
        return decimal.Ceiling((input * inputRate + output * outputRate) / Million * 100_000_000m) / 100_000_000m;
    }

    public AiPriceResult Price(AiPriceQuote quote, OpenAiOperation operation, string requestedModel, ObservedAiUsage usage)
    {
        var returned = usage.ReturnedModel;
        var different = !string.IsNullOrWhiteSpace(returned) && !ModelComparer.Equals(returned.Trim(), requestedModel.Trim());
        var tariff = different ? Resolve(returned!, operation, quote.At) : quote.Tariff;
        return PriceObserved(tariff, operation, usage, quote.ReservedUsd, different ? "ModelMismatch" : "MissingTariff");
    }

    public static AiPriceResult PriceObserved(OpenAiTariff? tariff, OpenAiOperation operation, ObservedAiUsage usage,
        decimal? reservation = null, string missingTariffStatus = "MissingTariff")
    {
        var details = usage.Details;
        AiPriceResult Unpriced(string status) => new(status, tariff, details, []);

        if (details?.Invalid == true || usage.Input is < 0 || usage.Output is < 0 || usage.Total is < 0 ||
            details?.CachedInput is < 0 || details?.Reasoning is < 0 || details?.CacheWrite is < 0 || details?.CachedInput > usage.Input ||
            details?.Reasoning > usage.Output || (usage is { Input: int i, Output: int o, Total: int t } && (long)i + o != t))
            return Unpriced("InvalidUsage");
        if (details?.Unsupported == true || details?.CacheWrite > 0) return Unpriced("UnsupportedUsage");
        if (usage.Input is not int input || usage.Output is not int output) return Unpriced("MissingUsage");
        if (tariff is null) return Unpriced(missingTariffStatus);

        var lines = new List<AiPriceLine>();
        bool Add(string dimension, int tokens, decimal? rate)
        {
            if (tokens < 0 || (tokens > 0 && !rate.HasValue)) return false;
            if (rate.HasValue) lines.Add(new(dimension, tokens, rate.Value, tokens * rate.Value / Million));
            return true;
        }

        decimal? savings = null;
        var status = "Calculated";
        switch (operation)
        {
            case OpenAiOperation.Responses:
                if (input > 0 && tariff.CachedInput.HasValue && details?.CachedInput is null)
                    return Unpriced("MissingUsage");
                var cached = details?.CachedInput ?? 0;
                if (!Add("Input", input - cached, tariff.Input) ||
                    !Add("CachedInput", cached, tariff.CachedInput) || !Add("Output", output, tariff.Output))
                    return Unpriced("MissingTariff");
                if (details?.CachedInput is not null && tariff.CachedInput is decimal cachedRate)
                    savings = Round(cached * (tariff.Input!.Value - cachedRate) / Million);
                if (input > 0 && details?.CachedInput is null) status = "StandardRateEstimate";
                break;
            case OpenAiOperation.Embeddings:
                if (output != 0) return Unpriced("InvalidUsage");
                Add("EmbeddingInput", input, tariff.Input);
                break;
            case OpenAiOperation.ImageEdits:
                if (input > 0 && (details?.TextInput is null || details.ImageInput is null))
                    return Unpriced("MissingUsage");
                var textInput = details?.TextInput ?? 0;
                var imageInput = details?.ImageInput ?? 0;
                var textOutput = details?.TextOutput ?? 0;
                var imageOutput = details?.ImageOutput ?? (details?.TextOutput is null ? output : -1);
                if (textInput < 0 || imageInput < 0 || textOutput < 0 || imageOutput < 0 ||
                    (long)textInput + imageInput != input || (long)textOutput + imageOutput != output)
                    return Unpriced("InvalidUsage");
                if (!Add("TextInput", textInput, tariff.Input) || !Add("ImageInput", imageInput, tariff.ImageInput) ||
                    !Add("ImageOutput", imageOutput, tariff.ImageOutput) || !Add("TextOutput", textOutput, tariff.Output))
                    return Unpriced("MissingTariff");
                break;
        }

        var cost = Round(lines.Sum(x => x.UnroundedUsd));
        return new(status, tariff, details, lines, cost, savings,
            reservation is decimal reserved && cost > reserved);
    }

    private static decimal Round(decimal value) => decimal.Round(value, 8, MidpointRounding.ToEven);
}
