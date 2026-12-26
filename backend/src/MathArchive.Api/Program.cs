using MathArchive.Application.Assistant;
using MathArchive.Api.Auth;
using System.Text;
using System.Text.Json.Serialization;
using FluentValidation;
using MathArchive.Api.Errors;
using MathArchive.Api.Health;
using MathArchive.Api.Startup;
using MathArchive.Application;
using MathArchive.Application.Ai;
using MathArchive.Infrastructure;
using MathArchive.Infrastructure.Auth;
using MathArchive.Infrastructure.Ai;
using MathArchive.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Net.Http.Headers;
using Microsoft.IdentityModel.Tokens;
using Microsoft.OpenApi.Models;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.EntityFrameworkCore;
using System.Threading.RateLimiting;

if (args is ["hash-password", var password])
{
    Console.WriteLine(new AdminPasswordHasher().Hash(password));
    return;
}

var migrateLocalDatabase = args is ["migrate-local-database"];
var builder = WebApplication.CreateBuilder(migrateLocalDatabase ? [] : args);
var localReplicas = builder.Environment.IsEnvironment("LocalReplicas");
var localDevelopment = builder.Environment.IsDevelopment() || localReplicas;
var instanceId = localReplicas ? builder.Configuration["LocalReplicas:InstanceId"] : null;
if (migrateLocalDatabase && !localReplicas)
{
    throw new InvalidOperationException("migrate-local-database requires the LocalReplicas environment.");
}
if (localReplicas && !migrateLocalDatabase && string.IsNullOrWhiteSpace(instanceId))
{
    throw new InvalidOperationException("LocalReplicas:InstanceId is required for each API replica.");
}

var renderPort = Environment.GetEnvironmentVariable("PORT");
var aspNetCoreUrls = Environment.GetEnvironmentVariable("ASPNETCORE_URLS");
if (!string.IsNullOrWhiteSpace(renderPort))
{
    builder.WebHost.UseUrls($"http://0.0.0.0:{renderPort}");
}
else if (string.IsNullOrWhiteSpace(aspNetCoreUrls))
{
    builder.WebHost.UseUrls("http://0.0.0.0:5293");
}

var allowedOrigins = GetAllowedOrigins(builder.Configuration, localDevelopment);
if (!builder.Environment.IsDevelopment() && allowedOrigins.Count == 0)
{
    throw new InvalidOperationException("AllowedOrigins must contain at least one production frontend origin.");
}

var trainerOrigin = builder.Configuration["Trainers:ContentOrigin"];
if (!string.IsNullOrWhiteSpace(trainerOrigin))
{
    if (!Uri.TryCreate(trainerOrigin, UriKind.Absolute, out var supplied) || supplied.UserInfo.Length > 0 || supplied.Fragment.Length > 0)
        throw new InvalidOperationException("Trainers:ContentOrigin must be a plain HTTP(S) origin.");
    var normalized = NormalizeOrigin(trainerOrigin)!;
    var uri = new Uri(normalized);
    if (uri.UserInfo.Length > 0 || uri.Fragment.Length > 0 ||
        (uri.Scheme != "https" && !localDevelopment) ||
        allowedOrigins.Any(x => new Uri(x).Host.Equals(uri.Host, StringComparison.OrdinalIgnoreCase)))
        throw new InvalidOperationException("Trainers:ContentOrigin must be a separate cookieless HTTPS host, different from the frontend.");
    builder.Configuration["Trainers:ContentOrigin"] = normalized;
}

builder.Services.Configure<MathArchive.Application.Documents.TrainerOptions>(builder.Configuration.GetSection("Trainers"));
builder.Services.AddOptions<MathArchive.Application.Documents.TrainerOptions>()
    .Validate(x => x.MaximumFileSize is > 0 and <= 20 * 1024 * 1024, "Trainer maximum file size must be between 1 byte and 20 MiB.").ValidateOnStart();
builder.Services.AddSingleton(services => new MathArchive.Api.TrainerResponsePolicy(GetAllowedOrigins(services.GetRequiredService<IConfiguration>(), localDevelopment)));
builder.Services.AddApplication();
var diagnoseCreates = MathArchive.Api.CreateDiagnostics.Enabled(builder.Environment, builder.Configuration);
if (diagnoseCreates)
    builder.Services.AddScoped<MathArchive.Application.Documents.ICreateDiagnostics, MathArchive.Api.CreateDiagnostics>();
builder.Services.AddInfrastructure(builder.Configuration, runHostedServices: !localReplicas);

builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    options.KnownNetworks.Clear();
    options.KnownProxies.Clear();
});

builder.Services.AddExceptionHandler<GlobalExceptionHandler>();
builder.Services.AddProblemDetails();
builder.Services
    .AddControllers()
    .AddJsonOptions(options =>
    {
        options.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter());
    });

builder.Services.AddCors(options =>
{
    options.AddPolicy("Frontend", policy =>
    {
        if (localDevelopment)
        {
            policy.SetIsOriginAllowed(origin =>
                allowedOrigins.Contains(origin.TrimEnd('/'), StringComparer.OrdinalIgnoreCase) ||
                IsLoopbackOrigin(origin));
        }
        else
        {
            policy.WithOrigins(allowedOrigins.ToArray());
        }

        policy.WithMethods("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")
            .WithHeaders(HeaderNames.Authorization, HeaderNames.ContentType, "X-Attempt-Token", "X-Student-Request").AllowCredentials()
            .WithExposedHeaders(localReplicas ? ["Content-Disposition", "X-Instance-Id"] : ["Content-Disposition"]);
    });
});

var jwtOptions = builder.Configuration.GetSection("Jwt").Get<JwtOptions>() ?? new JwtOptions();
if (string.IsNullOrWhiteSpace(jwtOptions.SigningKey))
{
    if (builder.Environment.IsDevelopment())
    {
        jwtOptions.SigningKey = "development-local-signing-key-at-least-32-chars";
    }
    else
    {
        throw new InvalidOperationException("Jwt:SigningKey must be configured.");
    }
}

ValidateAdminConfiguration(builder.Configuration, builder.Environment.IsDevelopment());
ValidateOpenAiPricing(builder.Configuration);

var signingKey = Encoding.UTF8.GetBytes(jwtOptions.SigningKey);

builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidateAudience = true,
            ValidateIssuerSigningKey = true,
            ValidateLifetime = true,
            ValidIssuer = jwtOptions.Issuer,
            ValidAudience = jwtOptions.Audience,
            IssuerSigningKey = new SymmetricSecurityKey(signingKey),
            ClockSkew = TimeSpan.FromMinutes(1)
        };
        options.Events = new JwtBearerEvents
        {
            OnChallenge = async context =>
            {
                context.HandleResponse();
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                await Results.Problem(
                    title: "Unauthorized",
                    detail: "Authentication is required to access this resource.",
                    statusCode: StatusCodes.Status401Unauthorized).ExecuteAsync(context.HttpContext);
            },
            OnForbidden = async context =>
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                await Results.Problem(
                    title: "Forbidden",
                    detail: "You do not have permission to access this resource.",
                    statusCode: StatusCodes.Status403Forbidden).ExecuteAsync(context.HttpContext);
            }
        };
    });

builder.Services.AddSingleton<GoogleStudentFlowStore>();
builder.Services.AddStudentAuthentication(builder.Configuration, localDevelopment);
builder.Services.AddAuthorization(options =>
{
    options.AddPolicy("AdminOnly", policy => policy.RequireRole("Admin"));
    options.AddPolicy("StudentOnly", policy => policy.AddAuthenticationSchemes(StudentAuthentication.Scheme).RequireAuthenticatedUser().RequireRole("Student"));
});
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.OnRejected = async (context, _) => await Results.Problem(statusCode: 429, title: "Тестування", detail: "Забагато запитів. Спробуйте пізніше.").ExecuteAsync(context.HttpContext);
    options.AddPolicy("StudentLogin", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(15), QueueLimit = 0, AutoReplenishment = true }));
    options.AddPolicy("TestStart", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true }));
    options.AddPolicy("TestAttempt", context =>
    {
        // Students in one classroom may share an IP. Partition autosave by capability,
        // so one class does not exhaust a single student's request allowance.
        var token = context.Request.Headers["X-Attempt-Token"].FirstOrDefault();
        var key = context.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? (token is { Length: 64 }
            ? MathArchive.Application.Testing.TestingService.Hash(token)
            : context.Connection.RemoteIpAddress?.ToString() ?? "unknown");
        return RateLimitPartition.GetFixedWindowLimiter(key,
            _ => new FixedWindowRateLimiterOptions { PermitLimit = 180, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true });
    });
    options.AddPolicy("StorageReconciliation", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.Identity?.Name ?? "admin",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 180, Window = TimeSpan.FromMinutes(1), QueueLimit = 0, AutoReplenishment = true }));
    options.AddPolicy("AiAnalysis", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.Identity?.Name ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 20,
            Window = TimeSpan.FromHours(1),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
});

builder.Services.AddHealthChecks()
    .AddCheck<DatabaseHealthCheck>("database")
    .AddCheck<FileStorageHealthCheck>("file_storage");

if (builder.Environment.IsDevelopment())
{
    builder.Services.AddEndpointsApiExplorer();
    builder.Services.AddSwaggerGen(options =>
    {
        options.SwaggerDoc("v1", new OpenApiInfo { Title = "MathArchive API", Version = "v1" });
        options.AddSecurityDefinition("Bearer", new OpenApiSecurityScheme
        {
            Name = "Authorization",
            Type = SecuritySchemeType.Http,
            Scheme = "bearer",
            BearerFormat = "JWT",
            In = ParameterLocation.Header
        });
        options.AddSecurityRequirement(new OpenApiSecurityRequirement
        {
            {
                new OpenApiSecurityScheme
                {
                    Reference = new OpenApiReference
                    {
                        Type = ReferenceType.SecurityScheme,
                        Id = "Bearer"
                    }
                },
                []
            }
        });
    });
}

var app = builder.Build();

if (migrateLocalDatabase || (!localReplicas && builder.Configuration.GetValue("Database:ApplyMigrationsOnStartup", true)))
{
    var migrationLogger = app.Services
        .GetRequiredService<ILoggerFactory>()
        .CreateLogger("StartupDatabaseMigration");

    await DatabaseMigrationRetry.ExecuteAsync(
        cancellationToken => MigrateDatabaseAsync(app, cancellationToken),
        migrationLogger,
        app.Lifetime.ApplicationStopping);
}

if (migrateLocalDatabase)
{
    await using (app)
    {
        // Initialize the shared student-cookie key ring before any replica starts.
        var provider = app.Services.GetRequiredService<IDataProtectionProvider>();
        _ = provider.CreateProtector("MathArchive.LocalReplicas").Protect("startup");
    }
    return;
}

app.UseForwardedHeaders();
if (instanceId is not null)
{
    app.Use(async (context, next) =>
    {
        context.Response.OnStarting(() =>
        {
            context.Response.Headers["X-Instance-Id"] = instanceId;
            return Task.CompletedTask;
        });
        await next();
    });
}
app.UseExceptionHandler();
// The content hostname exposes only trainers, never login, cookies, or application APIs.
app.Use(async (context, next) => {
    if (Uri.TryCreate(builder.Configuration["Trainers:ContentOrigin"], UriKind.Absolute, out var origin) &&
        origin.Authority.Equals(context.Request.Host.Value, StringComparison.OrdinalIgnoreCase))
    {
        if (context.Request.Method != "GET" || !context.Request.Path.StartsWithSegments("/api/trainer-content"))
        { context.Response.StatusCode = 404; return; }
        context.Request.Headers.Remove("Cookie");
        context.Request.Headers.Remove("Authorization");
        context.Response.OnStarting(() => { context.Response.Headers.Remove("Set-Cookie"); return Task.CompletedTask; });
    }
    await next(context);
});
if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI();
}

app.UseCors("Frontend");

if (!localDevelopment)
{
    app.UseHttpsRedirection();
}

app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();
if (diagnoseCreates) app.Use(MathArchive.Api.CreateDiagnostics.InvokeAsync);
// A non-simple header and exact trusted Origin are required for cookie-authenticated writes,
// including login/registration. Ordinary forms and untrusted cross-origin fetches cannot satisfy this.
app.Use(async (context, next) => {
    var path = context.Request.Path.Value ?? "";
    var studentWrite = path.StartsWith("/api/students", StringComparison.OrdinalIgnoreCase) ||
        path.StartsWith("/api/test-attempts", StringComparison.OrdinalIgnoreCase) ||
        (path.StartsWith("/api/tests/", StringComparison.OrdinalIgnoreCase) && path.EndsWith("/attempts", StringComparison.OrdinalIgnoreCase));
    if (studentWrite && context.Request.Method is not ("GET" or "HEAD" or "OPTIONS")) {
        var origin = context.Request.Headers.Origin.ToString().TrimEnd('/');
        var trusted = allowedOrigins.Contains(origin, StringComparer.OrdinalIgnoreCase) ||
            (localDevelopment && IsLoopbackOrigin(origin));
        if (context.Request.Headers["X-Student-Request"] != "1" || !trusted) {
            await Results.Problem(statusCode: 403, detail: "Неприпустиме джерело запиту. Оновіть сторінку.").ExecuteAsync(context); return;
        }
    }
    await next(context);
});
app.MapHealthChecks("/health", new HealthCheckOptions
{
    ResponseWriter = WriteHealthResponseAsync
}).AllowAnonymous();
app.MapControllers();

app.Run();

static async Task MigrateDatabaseAsync(WebApplication app, CancellationToken cancellationToken)
{
    await using var scope = app.Services.CreateAsyncScope();
    var dbContext = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
    await dbContext.Database.MigrateAsync(cancellationToken);
}

static void ValidateAdminConfiguration(IConfiguration configuration, bool isDevelopment)
{
    if (isDevelopment)
    {
        return;
    }

    var adminOptions = configuration.GetSection("Admin").Get<AdminOptions>() ?? new AdminOptions();
    if (string.IsNullOrWhiteSpace(adminOptions.Username))
    {
        throw new InvalidOperationException("Admin:Username must be configured.");
    }

    if (!IsValidAdminPasswordHash(adminOptions.PasswordHash))
    {
        throw new InvalidOperationException("Admin:PasswordHash must be configured with a valid PBKDF2-SHA256 hash.");
    }
}

static void ValidateOpenAiPricing(IConfiguration configuration)
{
    var options = configuration.GetSection("OpenAI").Get<OpenAiOptions>() ?? new OpenAiOptions();
    OpenAiPricingConfiguration.ApplyRootPricing(configuration, options);
    try { OpenAiUsageCostCalculator.ValidateRegistry(options); }
    catch (InvalidOperationException ex) { Console.Error.WriteLine($"Warning: {ex.Message}"); }
    foreach (var (model, pricing) in options.Pricing)
    {
        if (pricing.InputPerMillionTokensUsd < 0 || pricing.OutputPerMillionTokensUsd < 0 ||
            pricing.CachedInputPerMillionTokensUsd is < 0 || pricing.CachedInputPerMillionTokensUsd > pricing.InputPerMillionTokensUsd)
            Console.Error.WriteLine($"Warning: OpenAI pricing for model '{model}' has invalid input, cached input or output rates.");
    }
    var calculator = new OpenAiUsageCostCalculator(Microsoft.Extensions.Options.Options.Create(options));
    var assistant = configuration.GetSection("Assistant").Get<AssistantOptions>() ?? new AssistantOptions();
    foreach (var issue in OpenAiPricingReadiness.Check(assistant, options, calculator, DateTimeOffset.UtcNow)
        .Where(x => x.Status is "UnsupportedModel" or "MissingTariff"))
        Console.Error.WriteLine($"Warning: OpenAI pricing for {issue.Stage} ({issue.Model}): {issue.Status}.");
}

static bool IsValidAdminPasswordHash(string? passwordHash)
{
    if (string.IsNullOrWhiteSpace(passwordHash))
    {
        return false;
    }

    var parts = passwordHash.Split('$');
    if (parts is not ["PBKDF2-SHA256", var iterationsText, var saltText, var keyText])
    {
        return false;
    }

    if (!int.TryParse(iterationsText, out var iterations) || iterations <= 0)
    {
        return false;
    }

    try
    {
        return Convert.FromBase64String(saltText).Length == 16
            && Convert.FromBase64String(keyText).Length == 32;
    }
    catch (FormatException)
    {
        return false;
    }
}

static Task WriteHealthResponseAsync(HttpContext context, HealthReport report)
{
    context.Response.ContentType = "application/json";

    var response = new
    {
        status = report.Status.ToString(),
        service = "MathArchive.Api",
        timestamp = DateTimeOffset.UtcNow,
        checks = report.Entries.ToDictionary(
            entry => entry.Key,
            entry => new
            {
                status = entry.Value.Status.ToString(),
                description = entry.Value.Description,
                duration = entry.Value.Duration.TotalMilliseconds
            })
    };

    return context.Response.WriteAsJsonAsync(response);
}
static List<string> GetAllowedOrigins(IConfiguration configuration, bool isDevelopment)
{
    var configuredOrigins = configuration.GetSection("AllowedOrigins").Get<string[]>()
        ?? configuration.GetSection("Cors:AllowedOrigins").Get<string[]>()
        ?? [];

    var origins = configuredOrigins
        .Select(NormalizeOrigin)
        .Where(origin => origin is not null)
        .Select(origin => origin!)
        .Distinct(StringComparer.OrdinalIgnoreCase)
        .ToList();

    if (isDevelopment && origins.Count == 0)
    {
        origins.Add("http://localhost:5173");
        origins.Add("http://127.0.0.1:5173");
    }

    return origins;
}

static string? NormalizeOrigin(string? origin)
{
    var trimmed = origin?.Trim().TrimEnd('/');
    if (string.IsNullOrWhiteSpace(trimmed))
    {
        return null;
    }

    if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri) ||
        (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) ||
        !string.IsNullOrWhiteSpace(uri.PathAndQuery.Trim('/')))
    {
        throw new InvalidOperationException($"Allowed origin '{origin}' must be an absolute HTTP(S) origin without a path.");
    }

    return uri.GetLeftPart(UriPartial.Authority).TrimEnd('/');
}

static bool IsLoopbackOrigin(string origin)
{
    return Uri.TryCreate(origin, UriKind.Absolute, out var uri) &&
        (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps) &&
        uri.IsLoopback;
}

public partial class Program
{
}



