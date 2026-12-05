const SERVER_IMPORT_RE = /(?:^|\/)(?:[^/]+\.server(?:\.[cm]?[jt]sx?)?|public-database(?:\.[jt]s)?|curation(?:\.[jt]s)?|ai-news(?:\.[jt]s)?|open-source(?:\.[jt]s)?)$|^(?:better-sqlite3|@supabase\/supabase-js)(?:\/|$)/u;
const EXPOSED_SECRET_RE = /\bVITE_[A-Z0-9_]*(?:SECRET|SERVICE_ROLE|PRIVATE|TOKEN|API_KEY|PASSWORD)[A-Z0-9_]*\b/u;
const SENSITIVE_PATH_RE = /(?:^|\/)(?:data|knowledge)\/sensitive(?:\/|$)|tools\/smaug\/(?:\.state|smaug\.config\.json)/u;
const DARK_CLASS_RE = /(?:^|\s)dark:[^\s"'`]+/u;
const SQLITE_MULTI_AGG_RE = /\b(?:MAX\(\s*MAX\(|MIN\(\s*MIN\()/iu;

function stringValue(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]?.value?.cooked ?? null;
  return null;
}

export default {
  meta: { name: "site-arch" },
  rules: {
    "no-client-server-import": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          serverImport: "Do not import server/database module '{{source}}' directly in route views or components; call a TanStack Start server function in apps/web/src/functions/ instead.",
        },
      },
      create(context) {
        return {
          ImportDeclaration(node) {
            if (node.importKind === "type") return;
            const source = node.source?.value;
            if (typeof source !== "string") return;
            if (SERVER_IMPORT_RE.test(source)) {
              context.report({ node, messageId: "serverImport", data: { source } });
            }
          },
        };
      },
    },
    "no-exposed-secret-env": {
      meta: {
        type: "problem",
        schema: [{ enum: ["all", "client"] }],
        messages: {
          viteSecret: "Never prefix secrets or service-role credentials with VITE_ ('{{name}}').",
          clientServiceRole: "SUPABASE_SERVICE_ROLE_KEY is server-only and must not be referenced in client routes or components.",
        },
      },
      create(context) {
        const mode = context.options[0] ?? "all";
        const checkText = (node, text) => {
          const match = text.match(EXPOSED_SECRET_RE);
          if (match) context.report({ node, messageId: "viteSecret", data: { name: match[0] } });
          if (mode === "client" && text.includes("SUPABASE_SERVICE_ROLE_KEY")) {
            context.report({ node, messageId: "clientServiceRole" });
          }
        };
        return {
          Identifier(node) {
            checkText(node, node.name);
          },
          Literal(node) {
            if (typeof node.value === "string") checkText(node, node.value);
          },
          TemplateElement(node) {
            if (typeof node.value?.raw === "string") checkText(node, node.value.raw);
          },
        };
      },
    },
    "no-sensitive-runtime-path": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          sensitivePath: "Runtime web and public-data code must not reference sensitive local path '{{value}}'.",
        },
      },
      create(context) {
        const check = (node) => {
          const value = stringValue(node);
          if (value && SENSITIVE_PATH_RE.test(value)) {
            context.report({ node, messageId: "sensitivePath", data: { value } });
          }
        };
        return { Literal: check, TemplateLiteral: check };
      },
    },
    "no-dark-mode-class": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          darkClass: "This site is light-only (color-scheme: light); do not add Tailwind dark: classes.",
        },
      },
      create(context) {
        const check = (node) => {
          const value = stringValue(node);
          if (value && DARK_CLASS_RE.test(value)) {
            context.report({ node, messageId: "darkClass" });
          }
        };
        return { Literal: check, TemplateLiteral: check };
      },
    },
    "no-sqlite-multi-arg-max": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          multiMax: "SQLite scalar MAX(MAX(...), ...) / MIN(MIN(...), ...) returns NULL if any argument is NULL; use COALESCE or compare non-null values in JS.",
        },
      },
      create(context) {
        const check = (node) => {
          const value = stringValue(node);
          if (value && SQLITE_MULTI_AGG_RE.test(value)) {
            context.report({ node, messageId: "multiMax" });
          }
        };
        return { Literal: check, TemplateLiteral: check };
      },
    },
    "no-unconditional-smooth-scroll": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          smoothScroll: "Do not hardcode behavior: 'smooth'; branch on prefers-reduced-motion (use 'instant' when reduced motion is preferred).",
        },
      },
      create(context) {
        return {
          Property(node) {
            const keyName = node.key?.type === "Identifier" ? node.key.name : node.key?.value;
            if (keyName === "behavior" && stringValue(node.value) === "smooth") {
              context.report({ node, messageId: "smoothScroll" });
            }
          },
        };
      },
    },
  },
};
