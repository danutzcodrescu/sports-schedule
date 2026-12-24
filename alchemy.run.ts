import { worker } from "./worker.config.ts";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { cpSync, rmSync } from "node:fs";
import { basename } from "node:path";

const isProd = Effect.map(Alchemy.Stage, (stage) => stage === "prod");

// The production resources predate Alchemy and are matched by exact name. Every other
// stage must get generated names, or it would take over the production resources.
const inProd = <Props extends object>(props: Props) =>
  Effect.map(isProd, (prod): Partial<Props> => (prod ? props : {}));

// Alchemy rejects drizzle-kit's meta/ folder, so give it a copy with only the SQL files.
// Don't convert them with `drizzle-kit up`: production's history is keyed by these filenames.
const migrations = ".alchemy/migrations";
rmSync(migrations, { recursive: true, force: true });
cpSync("migrations", migrations, {
  recursive: true,
  filter: (source) => basename(source) !== "meta",
});

export const Database = Cloudflare.D1.Database(
  "Database",
  Effect.map(inProd({ name: "sports-schedule-db" }), (props) => ({
    ...props,
    migrations,
  })),
).pipe(Alchemy.RemovalPolicy.protect(isProd));

export const SportsCache = Cloudflare.KV.Namespace(
  "SportsCache",
  inProd({ title: "sports-schedule-sports-cache" }),
).pipe(Alchemy.RemovalPolicy.protect(isProd));

export const FeatureFlags = Cloudflare.KV.Namespace(
  "FeatureFlags",
  inProd({ title: "sports-schedule-feature-flags" }),
).pipe(Alchemy.RemovalPolicy.protect(isProd));

const rateLimit = (name: string, namespaceId: number, limit: number) =>
  Cloudflare.RateLimit(name, { namespaceId, simple: { limit, period: 60 } });

export const Website = Cloudflare.Website.Vite(
  "Website",
  Effect.gen(function* () {
    const { dev } = yield* Alchemy.AlchemyContext;
    const turnstileSecret = Config.Redacted("TURNSTILE_SECRET_KEY");

    return {
      ...(yield* inProd({ name: "sports-schedule" })),
      main: worker.main,
      compatibility: {
        date: worker.compatibilityDate,
        flags: worker.compatibilityFlags,
      },
      // Refresh event caches daily at midnight UTC.
      crons: ["0 0 * * *"],
      assets: {
        notFoundHandling: "single-page-application" as const,
        runWorkerFirst: ["/api/*", "/signup"],
      },
      // Must match BETTER_AUTH_URL.
      dev: { port: 5173, strictPort: true },
      env: {
        DB: Database,
        SPORTS_CACHE: SportsCache,
        FEATURE_FLAGS: FeatureFlags,
        // Namespace IDs identify the counters, so they must be unique within the account.
        API_RATE_LIMITER: rateLimit("API_RATE_LIMITER", 2026091606, 300),
        GENERAL_RATE_LIMITER: rateLimit("GENERAL_RATE_LIMITER", 2026091601, 120),
        SIGN_IN_RATE_LIMITER: rateLimit("SIGN_IN_RATE_LIMITER", 2026091602, 5),
        SIGN_UP_RATE_LIMITER: rateLimit("SIGN_UP_RATE_LIMITER", 2026091603, 3),
        SPORTS_RATE_LIMITER: rateLimit("SPORTS_RATE_LIMITER", 2026091604, 120),
        MUTATION_RATE_LIMITER: rateLimit("MUTATION_RATE_LIMITER", 2026091605, 20),
        BETTER_AUTH_SECRET: Config.Redacted("BETTER_AUTH_SECRET"),
        BETTER_AUTH_URL: Config.String("BETTER_AUTH_URL"),
        SPORTSDB_API_KEY: Config.Redacted("SPORTSDB_API_KEY"),
        // Local development falls back to Cloudflare's test key (see createAuth).
        TURNSTILE_SECRET_KEY: dev ? turnstileSecret.pipe(Config.withDefault("")) : turnstileSecret,
        SENTRY_DSN: Config.String("SENTRY_DSN").pipe(Config.withDefault("")),
        SENTRY_ENVIRONMENT: Config.String("SENTRY_ENVIRONMENT").pipe(
          Config.withDefault("production"),
        ),
      },
    };
  }),
).pipe(Alchemy.RemovalPolicy.protect(isProd));

export type WorkerEnv = Cloudflare.InferEnv<typeof Website>;

// Signup is off until the flag is set. Turn it on locally so accounts can be created.
const EnableLocalSignup = Alchemy.Action(
  "EnableLocalSignup",
  Effect.gen(function* () {
    const flags = yield* Cloudflare.KV.ReadWriteNamespace(FeatureFlags);
    return Effect.fn(function* (_input: { namespaceId: string }) {
      yield* flags.put("signup-enabled", "true");
    });
  }).pipe(Effect.provide(Cloudflare.KV.ReadWriteNamespaceLocal)),
);

export default Alchemy.Stack(
  "sports-schedule",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { dev } = yield* Alchemy.AlchemyContext;
    const website = yield* Website;
    if (dev) {
      const { namespaceId } = yield* FeatureFlags;
      yield* EnableLocalSignup({ namespaceId });
    }
    return { url: website.url };
  }),
);
