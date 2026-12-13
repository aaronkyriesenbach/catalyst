export type RegistryCredentials = { username: string; password: string };

type Challenge = { realm: string; service?: string; scope?: string };

const MANIFEST_TYPES = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

function parseChallenge(header: string | null): Challenge | undefined {
  if (header === null || !header.toLowerCase().startsWith("bearer ")) {
    return undefined;
  }

  const fields = new Map(
    [...header.matchAll(/(\w+)="([^"]*)"/g)].map(
      (match) => [match[1] ?? "", match[2] ?? ""] as const,
    ),
  );
  const realm = fields.get("realm");

  if (realm === undefined) {
    return undefined;
  }

  return {
    realm,
    service: fields.get("service"),
    scope: fields.get("scope"),
  };
}

async function fetchToken(
  challenge: Challenge,
  credentials: RegistryCredentials | undefined,
): Promise<string> {
  const url = new URL(challenge.realm);

  if (challenge.service !== undefined) {
    url.searchParams.set("service", challenge.service);
  }

  if (challenge.scope !== undefined) {
    url.searchParams.set("scope", challenge.scope);
  }

  const response = await fetch(url, {
    headers:
      credentials === undefined
        ? {}
        : {
            authorization: `Basic ${btoa(`${credentials.username}:${credentials.password}`)}`,
          },
  });

  if (!response.ok) {
    throw new Error(`Registry token request failed: ${response.status}`);
  }

  const body = (await response.json()) as {
    token?: string;
    access_token?: string;
  };
  const token = body.token ?? body.access_token;

  if (token === undefined) {
    throw new Error("Registry token response had no token");
  }

  return token;
}

export async function readManifestAnnotations(
  repository: string,
  reference: string,
  credentials?: RegistryCredentials,
): Promise<Record<string, string> | undefined> {
  const slash = repository.indexOf("/");
  const host = repository.slice(0, slash);
  const path = repository.slice(slash + 1);
  const url = `https://${host}/v2/${path}/manifests/${reference}`;
  const accept = { accept: MANIFEST_TYPES };

  let response = await fetch(url, { headers: accept });

  if (response.status === 401) {
    const challenge = parseChallenge(response.headers.get("www-authenticate"));

    if (challenge === undefined) {
      throw new Error(`${host} requires authentication it did not describe`);
    }

    const token = await fetchToken(challenge, credentials);

    response = await fetch(url, {
      headers: { ...accept, authorization: `Bearer ${token}` },
    });
  }

  if (response.status === 404) {
    return undefined;
  }

  if (!response.ok) {
    throw new Error(
      `Reading ${repository}:${reference} failed: ${response.status}`,
    );
  }

  const manifest = (await response.json()) as {
    annotations?: Record<string, string>;
  };

  return manifest.annotations ?? {};
}
