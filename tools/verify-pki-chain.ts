import {
  X509Certificate,
  createHash,
  verify as verifySignature,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { appUrl } from "@catalyst/platform/hostnames";
import {
  openbaoSubDomain,
  pkiMountPath,
} from "@catalyst/shared-apps/openbao/common";

const usage = `Usage: bun run verify-pki-chain (--context <ctx> --namespace <ns> --secret <name> | --cert-file <pem>) --cluster <name> [--expect good|revoked] [--root <pem>]

Verifies a certificate issued by the OpenBao intermediate of <cluster>
(pki-<cluster>): the chain validates to the committed internal root, the
leaf lives at most 2160h, the CRL and OCSP URLs point at the cluster's own
mount, the CRL is signed by the intermediate, and the leaf's CRL and OCSP
state equals --expect (default good). Only tls.crt of the Secret is read. Exits
non-zero when any check fails.`;

const MAX_LEAF_LIFETIME_HOURS = 2160;
const MS_PER_HOUR = 3_600_000;
const defaultRootPath = new URL(
  "../packages/shared-apps/cert-manager/internal-root-ca.crt",
  import.meta.url,
);

export const TAG_INTEGER = 0x02;
export const TAG_OCTET_STRING = 0x04;
export const TAG_NULL = 0x05;
const TAG_OID = 0x06;
export const TAG_ENUMERATED = 0x0a;
export const TAG_UTC_TIME = 0x17;
const TAG_GENERALIZED_TIME = 0x18;
export const TAG_SEQUENCE = 0x30;
export const TAG_CONTEXT_0 = 0xa0;
const TAG_CONTEXT_3 = 0xa3;
const TAG_URI = 0x86;

const OID_SHA1 = "1.3.14.3.2.26";
const OID_CRL_DISTRIBUTION_POINTS = "2.5.29.31";
const OID_AUTHORITY_INFO_ACCESS = "1.3.6.1.5.5.7.1.1";
const OID_OCSP_METHOD = "1.3.6.1.5.5.7.48.1";
const OID_BASIC_OCSP_RESPONSE = "1.3.6.1.5.5.7.48.1.1";

const signatureHashes: Readonly<Record<string, string>> = {
  "1.2.840.10045.4.3.2": "sha256",
  "1.2.840.10045.4.3.3": "sha384",
  "1.2.840.10045.4.3.4": "sha512",
  "1.2.840.113549.1.1.11": "sha256",
  "1.2.840.113549.1.1.12": "sha384",
  "1.2.840.113549.1.1.13": "sha512",
};

export type Der = {
  readonly tag: number;
  readonly raw: Buffer;
  readonly content: Buffer;
};

export type OcspState = "good" | "revoked" | "unknown";

export type Expectation = "good" | "revoked";

export function readDer(buffer: Buffer, offset = 0): Der {
  const tag = buffer[offset];
  const first = buffer[offset + 1];
  if (tag === undefined || first === undefined) {
    throw new Error("DER element is truncated");
  }
  let length = first;
  let headerLength = 2;
  if (first >= 0x80) {
    const lengthBytes = first - 0x80;
    if (lengthBytes === 0 || lengthBytes > 4) {
      throw new Error("DER length form is not supported");
    }
    length = 0;
    for (let index = 0; index < lengthBytes; index += 1) {
      length = length * 256 + (buffer[offset + 2 + index] ?? 0);
    }
    headerLength = 2 + lengthBytes;
  }
  const end = offset + headerLength + length;
  if (end > buffer.length) {
    throw new Error("DER element exceeds its container");
  }

  return {
    tag,
    raw: buffer.subarray(offset, end),
    content: buffer.subarray(offset + headerLength, end),
  };
}

export function derChildren(node: Der): Der[] {
  const children: Der[] = [];
  let offset = 0;
  while (offset < node.content.length) {
    const child = readDer(node.content, offset);
    children.push(child);
    offset += child.raw.length;
  }

  return children;
}

function requireNode(node: Der | undefined, what: string): Der {
  if (node === undefined) {
    throw new Error(`missing ${what}`);
  }

  return node;
}

export function decodeOid(node: Der): string {
  const [first, ...rest] = node.content;
  if (first === undefined) {
    throw new Error("empty OID");
  }
  const parts: number[] = [Math.floor(first / 40), first % 40];
  let value = 0;
  for (const byte of rest) {
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      parts.push(value);
      value = 0;
    }
  }

  return parts.join(".");
}

export function decodeTime(node: Der): Date {
  const text = node.content.toString("ascii");
  const match =
    node.tag === TAG_UTC_TIME
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text)
      : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text);
  if (match === null) {
    throw new Error(`unsupported time ${text}`);
  }
  const [year, month, day, hour, minute, second] = match
    .slice(1)
    .map((part) => Number(part)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const fullYear =
    node.tag === TAG_UTC_TIME ? year + (year >= 50 ? 1900 : 2000) : year;

  return new Date(Date.UTC(fullYear, month - 1, day, hour, minute, second));
}

export function normaliseSerial(bytes: Buffer): string {
  return bytes.toString("hex").replace(/^0+/, "").toUpperCase();
}

function encodeLength(length: number): Buffer {
  if (length < 0x80) {
    return Buffer.from([length]);
  }
  const bytes: number[] = [];
  let rest = length;
  while (rest > 0) {
    bytes.unshift(rest & 0xff);
    rest = Math.floor(rest / 256);
  }

  return Buffer.from([0x80 + bytes.length, ...bytes]);
}

export function encodeDer(tag: number, ...parts: Buffer[]): Buffer {
  const content = Buffer.concat(parts);

  return Buffer.concat([
    Buffer.from([tag]),
    encodeLength(content.length),
    content,
  ]);
}

export function encodeOid(oid: string): Buffer {
  const [first = 0, second = 0, ...rest] = oid.split(".").map(Number);
  const bytes: number[] = [first * 40 + second];
  for (const part of rest) {
    const group: number[] = [part & 0x7f];
    let remaining = Math.floor(part / 128);
    while (remaining > 0) {
      group.unshift((remaining & 0x7f) | 0x80);
      remaining = Math.floor(remaining / 128);
    }
    bytes.push(...group);
  }

  return encodeDer(TAG_OID, Buffer.from(bytes));
}

type CertificateParts = {
  readonly serial: Buffer;
  readonly issuerName: Buffer;
  readonly subjectName: Buffer;
  readonly keyBits: Buffer;
  readonly extensions: Map<string, Buffer>;
};

export function certificateParts(
  certificate: X509Certificate,
): CertificateParts {
  const body = requireNode(
    derChildren(readDer(certificate.raw))[0],
    "tbsCertificate",
  );
  const fields = derChildren(body);
  const base = fields[0]?.tag === TAG_CONTEXT_0 ? 1 : 0;
  const spki = requireNode(fields[base + 5], "subjectPublicKeyInfo");
  const keyBits = requireNode(derChildren(spki)[1], "subjectPublicKey").content;
  const extensions = new Map<string, Buffer>();
  const extensionList = fields.find((field) => field.tag === TAG_CONTEXT_3);
  if (extensionList !== undefined) {
    const sequence = requireNode(derChildren(extensionList)[0], "extensions");
    for (const extension of derChildren(sequence)) {
      const parts = derChildren(extension);
      const value = requireNode(parts[parts.length - 1], "extension value");
      extensions.set(
        decodeOid(requireNode(parts[0], "extension id")),
        value.content,
      );
    }
  }

  return {
    serial: requireNode(fields[base], "serial").content,
    issuerName: requireNode(fields[base + 2], "issuer").raw,
    subjectName: requireNode(fields[base + 4], "subject").raw,
    keyBits: keyBits.subarray(1),
    extensions,
  };
}

function uriNodes(node: Der): Der[] {
  if (node.tag === TAG_URI) {
    return [node];
  }
  if ((node.tag & 0x20) === 0) {
    return [];
  }

  return derChildren(node).flatMap(uriNodes);
}

export function crlUrls(certificate: X509Certificate): string[] {
  const value = certificateParts(certificate).extensions.get(
    OID_CRL_DISTRIBUTION_POINTS,
  );
  if (value === undefined) {
    return [];
  }

  return uriNodes(readDer(value)).map((node) => node.content.toString("ascii"));
}

export function ocspUrls(certificate: X509Certificate): string[] {
  const value = certificateParts(certificate).extensions.get(
    OID_AUTHORITY_INFO_ACCESS,
  );
  if (value === undefined) {
    return [];
  }

  return derChildren(readDer(value)).flatMap((description) => {
    const [method, location] = derChildren(description);
    if (
      method === undefined ||
      location === undefined ||
      decodeOid(method) !== OID_OCSP_METHOD ||
      location.tag !== TAG_URI
    ) {
      return [];
    }

    return [location.content.toString("ascii")];
  });
}

export type ChainReport = {
  readonly links: string[];
  readonly problems: string[];
};

function subjectOf(certificate: X509Certificate): string {
  const subject: string | undefined = certificate.subject;
  return subject === undefined || subject === ""
    ? "(empty subject)"
    : subject.replaceAll("\n", ",");
}

export function checkChain(
  chain: readonly X509Certificate[],
  root: X509Certificate,
): ChainReport {
  const links: string[] = [];
  const problems: string[] = [];
  const full = [...chain];
  const top = full[full.length - 1];
  if (top !== undefined && top.fingerprint256 !== root.fingerprint256) {
    full.push(root);
  }
  for (let index = 0; index + 1 < full.length; index += 1) {
    const child = full[index];
    const parent = full[index + 1];
    if (child === undefined || parent === undefined) {
      continue;
    }
    const linked = child.checkIssued(parent) && child.verify(parent.publicKey);
    links.push(`${subjectOf(child)} <- ${subjectOf(parent)}`);
    if (!linked) {
      problems.push(
        `${subjectOf(child)} is not signed by ${subjectOf(parent)}`,
      );
    }
  }

  return { links, problems };
}

export type Crl = {
  readonly nextUpdate: Date | undefined;
  readonly revokedSerials: ReadonlySet<string>;
  readonly signatureValid: boolean | undefined;
};

export function parseCrl(der: Buffer, issuer: X509Certificate): Crl {
  const list = derChildren(readDer(der));
  const body = requireNode(list[0], "tbsCertList");
  const algorithm = requireNode(list[1], "signatureAlgorithm");
  const signature = requireNode(list[2], "signatureValue");
  const fields = derChildren(body);
  const times = fields.filter(
    (field) => field.tag === TAG_UTC_TIME || field.tag === TAG_GENERALIZED_TIME,
  );
  const firstTime = fields.indexOf(requireNode(times[0], "thisUpdate"));
  const revoked = fields
    .slice(firstTime + times.length)
    .find((field) => field.tag === TAG_SEQUENCE);
  const revokedSerials = new Set<string>(
    revoked === undefined
      ? []
      : derChildren(revoked).map((entry) =>
          normaliseSerial(
            requireNode(derChildren(entry)[0], "revoked serial").content,
          ),
        ),
  );
  const hash =
    signatureHashes[
      decodeOid(requireNode(derChildren(algorithm)[0], "algorithm id"))
    ];
  const signatureValid =
    hash === undefined
      ? undefined
      : verifySignature(
          hash,
          body.raw,
          issuer.publicKey,
          signature.content.subarray(1),
        );

  return {
    nextUpdate: times[1] === undefined ? undefined : decodeTime(times[1]),
    revokedSerials,
    signatureValid,
  };
}

export function buildOcspRequest(
  leaf: X509Certificate,
  issuer: X509Certificate,
): Buffer {
  const issuerParts = certificateParts(issuer);
  const leafParts = certificateParts(leaf);
  const hashed = (data: Buffer): Buffer =>
    encodeDer(TAG_OCTET_STRING, createHash("sha1").update(data).digest());
  const certId = encodeDer(
    TAG_SEQUENCE,
    encodeDer(TAG_SEQUENCE, encodeOid(OID_SHA1), encodeDer(TAG_NULL)),
    hashed(leafParts.issuerName),
    hashed(issuerParts.keyBits),
    encodeDer(TAG_INTEGER, leafParts.serial),
  );

  return encodeDer(
    TAG_SEQUENCE,
    encodeDer(
      TAG_SEQUENCE,
      encodeDer(TAG_SEQUENCE, encodeDer(TAG_SEQUENCE, certId)),
    ),
  );
}

export type OcspResult = {
  readonly state: OcspState;
  readonly signatureValid: boolean | undefined;
};

export function parseOcspResponse(
  der: Buffer,
  issuer: X509Certificate,
): OcspResult {
  const outer = derChildren(readDer(der));
  const status = requireNode(outer[0], "responseStatus");
  if (status.tag !== TAG_ENUMERATED || status.content[0] !== 0) {
    throw new Error(`OCSP responder status ${status.content.toString("hex")}`);
  }
  const responseBytes = requireNode(
    derChildren(requireNode(outer[1], "responseBytes"))[0],
    "ResponseBytes",
  );
  const [responseType, response] = derChildren(responseBytes);
  if (
    decodeOid(requireNode(responseType, "responseType")) !==
    OID_BASIC_OCSP_RESPONSE
  ) {
    throw new Error("OCSP response is not a basic response");
  }
  const basic = derChildren(readDer(requireNode(response, "response").content));
  const data = requireNode(basic[0], "tbsResponseData");
  const algorithm = requireNode(basic[1], "signatureAlgorithm");
  const signature = requireNode(basic[2], "signature");
  const responses = requireNode(
    derChildren(data).find((field) => field.tag === TAG_SEQUENCE),
    "responses",
  );
  const single = derChildren(
    requireNode(derChildren(responses)[0], "SingleResponse"),
  );
  const certStatus = requireNode(single[1], "certStatus");
  const states: Readonly<Record<number, OcspState>> = {
    0x80: "good",
    0xa1: "revoked",
    0x82: "unknown",
  };
  const hash =
    signatureHashes[
      decodeOid(requireNode(derChildren(algorithm)[0], "algorithm id"))
    ];

  return {
    state: states[certStatus.tag] ?? "unknown",
    signatureValid:
      hash === undefined
        ? undefined
        : verifySignature(
            hash,
            data.raw,
            issuer.publicKey,
            signature.content.subarray(1),
          ),
  };
}

type Check = {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
};

function pemCertificates(pem: string): X509Certificate[] {
  return (
    pem.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ??
    []
  ).map((block) => new X509Certificate(block));
}

async function kubectlSecretCertificate(
  context: string,
  namespace: string,
  secret: string,
): Promise<string> {
  const child = Bun.spawn(
    [
      "kubectl",
      "--context",
      context,
      "-n",
      namespace,
      "get",
      "secret",
      secret,
      "-o",
      'go-template={{index .data "tls.crt" | base64decode}}',
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [output, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`kubectl failed: ${error.trim()}`);
  }

  return output;
}

type Options = {
  readonly cluster: string;
  readonly expectation: Expectation;
  readonly rootPath: string | URL;
  readonly source:
    | { readonly kind: "file"; readonly path: string }
    | {
        readonly kind: "secret";
        readonly context: string;
        readonly namespace: string;
        readonly secret: string;
      };
};

function parseArguments(argv: readonly string[]): Options {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);

    return index === -1 ? undefined : argv[index + 1];
  };
  const cluster = value("--cluster");
  if (argv.includes("--help") || cluster === undefined) {
    console.error(usage);
    process.exit(argv.includes("--help") ? 0 : 2);
  }
  const expectation = value("--expect") ?? "good";
  if (expectation !== "good" && expectation !== "revoked") {
    throw new Error("--expect must be good or revoked");
  }
  const certFile = value("--cert-file");
  const context = value("--context");
  const namespace = value("--namespace");
  const secret = value("--secret");
  const source: Options["source"] =
    certFile !== undefined
      ? { kind: "file", path: certFile }
      : context !== undefined && namespace !== undefined && secret !== undefined
        ? { kind: "secret", context, namespace, secret }
        : (() => {
            throw new Error(
              "give --cert-file or all of --context, --namespace and --secret",
            );
          })();

  return {
    cluster,
    expectation,
    rootPath: value("--root") ?? defaultRootPath,
    source,
  };
}

export async function verifyPkiChain(options: Options): Promise<Check[]> {
  const checks: Check[] = [];
  const record = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };
  const pem =
    options.source.kind === "file"
      ? readFileSync(options.source.path, "utf8")
      : await kubectlSecretCertificate(
          options.source.context,
          options.source.namespace,
          options.source.secret,
        );
  const chain = pemCertificates(pem);
  const root = pemCertificates(readFileSync(options.rootPath, "utf8"))[0];
  if (root === undefined) {
    throw new Error("the root file holds no certificate");
  }
  const leaf = chain[0];
  const issuer = chain[1];
  if (leaf === undefined || issuer === undefined) {
    record("chain", false, "tls.crt needs the leaf and its intermediate");

    return checks;
  }

  const report = checkChain(chain, root);
  record(
    "chain to root",
    report.problems.length === 0,
    report.problems.length === 0
      ? report.links.join("; ")
      : report.problems.join("; "),
  );

  const mount = `${appUrl("openbao", { subDomain: openbaoSubDomain })}/v1/${pkiMountPath(options.cluster)}`;
  const now = Date.now();
  const notBefore = new Date(leaf.validFrom).getTime();
  const notAfter = new Date(leaf.validTo).getTime();
  const lifetimeHours = (notAfter - notBefore) / MS_PER_HOUR;
  record(
    "leaf validity",
    now >= notBefore &&
      now < notAfter &&
      lifetimeHours <= MAX_LEAF_LIFETIME_HOURS + 0.1,
    `lifetime ${lifetimeHours.toFixed(1)}h, expires ${leaf.validTo}`,
  );
  record(
    "issuer is the cluster intermediate",
    subjectOf(issuer).includes(`lab53 ${options.cluster} intermediate ca`),
    subjectOf(issuer),
  );

  const crl = crlUrls(leaf);
  const ocsp = ocspUrls(leaf);
  record(
    "CRL and OCSP URLs",
    crl.length > 0 &&
      ocsp.length > 0 &&
      [...crl, ...ocsp].every((url) => url.startsWith(`${mount}/`)),
    `crl ${crl.join(",") || "none"}; ocsp ${ocsp.join(",") || "none"}`,
  );

  const serial = normaliseSerial(Buffer.from(leaf.serialNumber, "hex"));
  const crlUrl = crl[0];
  if (crlUrl !== undefined) {
    const response = await fetch(crlUrl);
    const list = parseCrl(Buffer.from(await response.arrayBuffer()), issuer);
    const listed = list.revokedSerials.has(serial);
    record(
      "CRL",
      response.ok &&
        list.signatureValid === true &&
        (list.nextUpdate === undefined || list.nextUpdate.getTime() > now) &&
        listed === (options.expectation === "revoked"),
      `serial ${listed ? "listed" : "not listed"} among ${list.revokedSerials.size} revoked; signature ${String(list.signatureValid)}; next update ${list.nextUpdate?.toISOString() ?? "none"}`,
    );
  }

  const ocspUrl = ocsp[0];
  if (ocspUrl !== undefined) {
    const response = await fetch(ocspUrl, {
      method: "POST",
      headers: { "content-type": "application/ocsp-request" },
      body: new Uint8Array(buildOcspRequest(leaf, issuer)),
    });
    const result = parseOcspResponse(
      Buffer.from(await response.arrayBuffer()),
      issuer,
    );
    record(
      "OCSP",
      response.ok &&
        result.signatureValid === true &&
        result.state === options.expectation,
      `state ${result.state}; signature ${String(result.signatureValid)}`,
    );
  }

  return checks;
}

if (import.meta.main) {
  const checks = await verifyPkiChain(parseArguments(Bun.argv.slice(2)));
  for (const check of checks) {
    console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name}: ${check.detail}`);
  }
  process.exit(checks.every((check) => check.ok) ? 0 : 1);
}
