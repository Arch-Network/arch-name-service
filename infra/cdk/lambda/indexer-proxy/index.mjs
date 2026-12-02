const VALIDATOR_RPC_URLS = {
  mainnet: process.env.MAINNET_RPC_URL || "https://rpc.mainnet.arch.network",
  testnet: process.env.TESTNET_RPC_URL || "https://rpc.testnet.arch.network",
};

const EXPLORER_REST_BASES = {
  mainnet:
    process.env.MAINNET_REST_BASE ||
    "https://explorer.arch.network/api/v1/mainnet",
  testnet:
    process.env.TESTNET_REST_BASE ||
    "https://explorer.arch.network/api/v1/testnet",
};

const BASE_ALLOWED_RPC_METHODS = [
  "get_best_block_hash",
  "get_best_finalized_block_hash",
  "get_block_count",
  "get_multiple_accounts",
  "get_processed_transaction",
  "get_program_accounts",
  "get_slot",
  "read_account_info",
  "send_transaction",
];

const ALLOWED_RPC_METHODS_BY_NETWORK = {
  mainnet: new Set(BASE_ALLOWED_RPC_METHODS),
  testnet: new Set([...BASE_ALLOWED_RPC_METHODS, "create_account_with_faucet"]),
};

/**
 * Same-origin REST proxy allowlist. Paths are relative to /api/v1/{network}/.
 * Write/admin/auth/faucet/bitcoin mutation surfaces are intentionally excluded.
 */
const ALLOWED_REST_PREFIXES = [
  "accounts/",
  "programs/",
  "search",
  "network/",
  "blocks/",
  "blocks",
  "transactions/",
];

let secretsClient;
let cachedApiKey;
let apiKeyLookupAttempted = false;

async function getOptionalApiKey() {
  if (cachedApiKey !== undefined) return cachedApiKey;
  if (apiKeyLookupAttempted || !process.env.INDEXER_API_KEY_SECRET_ARN) {
    return null;
  }
  apiKeyLookupAttempted = true;
  try {
    const { GetSecretValueCommand, SecretsManagerClient } = await import(
      "@aws-sdk/client-secrets-manager"
    );
    secretsClient ??= new SecretsManagerClient({});
    const response = await secretsClient.send(
      new GetSecretValueCommand({
        SecretId: process.env.INDEXER_API_KEY_SECRET_ARN,
      }),
    );
    cachedApiKey = response.SecretString || null;
    return cachedApiKey;
  } catch {
    // Explorer REST endpoints work publicly; fall back without auth header if
    // the secret is unset or empty.
    cachedApiKey = null;
    return null;
  }
}

function response(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  };
}

function requestPath(event) {
  const raw =
    event.rawPath ??
    event.path ??
    event.requestContext?.http?.path ??
    "";
  // API Gateway stage prefix e.g. /prod/rpc/mainnet → /rpc/mainnet
  return raw.replace(/^\/prod(?=\/|$)/, "") || raw;
}

function parseRpcRoute(path) {
  const clean = path.replace(/\/+$/, "");
  if (clean === "/rpc" || clean === "/rpc/mainnet") return "mainnet";
  if (clean === "/rpc/testnet") return "testnet";
  return null;
}

function parseRestRoute(path) {
  const match = path.match(/^\/(rest|explorer)(?:\/(.*))?$/);
  if (!match) return null;
  const tail = (match[2] ?? "").replace(/^\/+/, "");
  if (tail === "mainnet" || tail.startsWith("mainnet/")) {
    return { network: "mainnet", relative: tail.slice("mainnet".length).replace(/^\/+/, "") };
  }
  if (tail === "testnet" || tail.startsWith("testnet/")) {
    return { network: "testnet", relative: tail.slice("testnet".length).replace(/^\/+/, "") };
  }
  return { network: "mainnet", relative: tail };
}

function isAllowedRestPath(relativePath) {
  const normalized = relativePath.replace(/^\/+/, "");
  if (!normalized || normalized.includes("..") || normalized.includes("//")) {
    return false;
  }
  // Block query-string smuggling via path
  if (normalized.includes("?") || normalized.includes("#")) {
    return false;
  }
  return ALLOWED_REST_PREFIXES.some(
    (prefix) =>
      normalized === prefix.replace(/\/$/, "") || normalized.startsWith(prefix),
  );
}

async function handleRpc(event, network) {
  let request;
  try {
    request = JSON.parse(event.body ?? "");
  } catch {
    return response(400, { error: "invalid_json" });
  }

  const allowedMethods = ALLOWED_RPC_METHODS_BY_NETWORK[network];
  if (
    Array.isArray(request) ||
    request?.jsonrpc !== "2.0" ||
    typeof request?.method !== "string" ||
    !allowedMethods.has(request.method)
  ) {
    return response(400, {
      error: "unsupported_rpc_request",
      message: `This proxy only accepts allowed ANS ${network} RPC methods.`,
    });
  }

  const upstream = await fetch(VALIDATOR_RPC_URLS[network], {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });

  return {
    statusCode: upstream.status,
    headers: {
      "cache-control": "no-store",
      "content-type":
        upstream.headers.get("content-type") ?? "application/json",
    },
    body: await upstream.text(),
  };
}

async function handleExplorerRest(event, method, network, relative) {
  if (!isAllowedRestPath(relative)) {
    return response(403, {
      error: "path_not_allowed",
      message: "This proxy only forwards allowlisted Explorer REST read paths.",
    });
  }

  // Strip abusive query keys; allow a small safe set used by list endpoints.
  const incoming = event.queryStringParameters ?? {};
  const allowedQuery = new Set([
    "limit",
    "page",
    "offset",
    "q",
    "cursor",
    "before",
    "after",
  ]);
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(incoming)) {
    if (!allowedQuery.has(key) || value == null) continue;
    // Cap length to blunt abuse
    const truncated = String(value).slice(0, 128);
    query.set(key, truncated);
  }
  const qs = query.toString();
  const baseUrl = EXPLORER_REST_BASES[network];
  const upstreamUrl = `${baseUrl}/${relative}${qs ? `?${qs}` : ""}`;

  const headers = { accept: "application/json" };
  const apiKey = await getOptionalApiKey();
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  const upstream = await fetch(upstreamUrl, {
    method,
    headers,
  });

  return {
    statusCode: upstream.status,
    headers: {
      "cache-control": "no-store",
      "content-type":
        upstream.headers.get("content-type") ?? "application/json",
    },
    body: await upstream.text(),
  };
}

export async function handler(event) {
  const method = event.requestContext?.http?.method ?? event.httpMethod ?? "GET";
  const path = requestPath(event);

  const rpcNetwork = parseRpcRoute(path);
  if (rpcNetwork) {
    if (method !== "POST") {
      return response(405, { error: "method_not_allowed" });
    }
    return handleRpc(event, rpcNetwork);
  }

  const restRoute = parseRestRoute(path);
  if (restRoute) {
    if (method !== "GET" && method !== "HEAD") {
      return response(405, { error: "method_not_allowed" });
    }
    return handleExplorerRest(event, method, restRoute.network, restRoute.relative);
  }

  return response(404, { error: "not_found" });
}
