import { describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type Der,
  TAG_ENUMERATED,
  TAG_INTEGER,
  TAG_OCTET_STRING,
  TAG_SEQUENCE,
  TAG_UTC_TIME,
  buildOcspRequest,
  certificateParts,
  checkChain,
  crlUrls,
  decodeOid,
  decodeTime,
  derChildren,
  encodeDer,
  encodeOid,
  normaliseSerial,
  ocspUrls,
  parseCrl,
  parseOcspResponse,
  readDer,
} from "./verify-pki-chain";

const root = new X509Certificate(
  readFileSync(
    new URL(
      "../packages/shared-apps/cert-manager/internal-root-ca.crt",
      import.meta.url,
    ),
  ),
);

const CONTEXT_0_IMPLICIT = 0x80;
const CONTEXT_1_CONSTRUCTED = 0xa1;
const CONTEXT_0_CONSTRUCTED = 0xa0;
const signatureMarker = encodeDer(0x03, Buffer.from([0, 1, 2]));

function requireDer(node: Der | undefined): Der {
  if (node === undefined) {
    throw new Error("missing DER node");
  }

  return node;
}

function descend(node: Der, ...path: number[]): Der {
  return path.reduce(
    (current, index) => requireDer(derChildren(current)[index]),
    node,
  );
}

describe("DER helpers", () => {
  test("round-trips an OID", () => {
    const oid = "1.3.6.1.5.5.7.48.1.1";

    expect(decodeOid(readDer(encodeOid(oid)))).toBe(oid);
  });

  test("decodes a UTCTime", () => {
    const node = readDer(
      encodeDer(TAG_UTC_TIME, Buffer.from("261129205146Z", "ascii")),
    );

    expect(decodeTime(node).toISOString()).toBe("2026-11-29T20:51:46.000Z");
  });

  test("normalises a serial without leading zeros", () => {
    expect(normaliseSerial(Buffer.from([0, 0xab, 0x01]))).toBe("AB01");
  });
});

describe("the internal root", () => {
  test("is its own issuer in the chain check", () => {
    expect(checkChain([root], root)).toEqual({ links: [], problems: [] });
  });

  test("has no CRL or OCSP URLs", () => {
    expect(crlUrls(root)).toEqual([]);
    expect(ocspUrls(root)).toEqual([]);
  });

  test("exposes a serial and a name", () => {
    const parts = certificateParts(root);

    expect(parts.serial.length).toBeGreaterThan(0);
    expect(parts.subjectName.equals(parts.issuerName)).toBe(true);
  });
});

describe("buildOcspRequest", () => {
  test("encodes one SHA-1 CertID", () => {
    const certId = derChildren(
      descend(readDer(buildOcspRequest(root, root)), 0, 0, 0, 0),
    );
    const [algorithm, nameHash, keyHash, serial] = certId;

    expect(decodeOid(descend(requireDer(algorithm), 0))).toBe("1.3.14.3.2.26");
    expect(nameHash?.content.length).toBe(20);
    expect(keyHash?.content.length).toBe(20);
    expect(serial?.tag).toBe(TAG_INTEGER);
    expect(serial?.content.equals(certificateParts(root).serial)).toBe(true);
  });
});

function ocspResponse(certStatus: Buffer): Buffer {
  const single = encodeDer(
    TAG_SEQUENCE,
    encodeDer(TAG_SEQUENCE),
    certStatus,
    encodeDer(TAG_UTC_TIME, Buffer.from("261129205146Z", "ascii")),
  );
  const data = encodeDer(TAG_SEQUENCE, encodeDer(TAG_SEQUENCE, single));
  const basic = encodeDer(
    TAG_SEQUENCE,
    data,
    encodeDer(TAG_SEQUENCE, encodeOid("1.2.840.10045.4.3.3")),
    signatureMarker,
  );

  return encodeDer(
    TAG_SEQUENCE,
    encodeDer(TAG_ENUMERATED, Buffer.from([0])),
    encodeDer(
      CONTEXT_0_CONSTRUCTED,
      encodeDer(
        TAG_SEQUENCE,
        encodeOid("1.3.6.1.5.5.7.48.1.1"),
        encodeDer(TAG_OCTET_STRING, basic),
      ),
    ),
  );
}

describe("parseOcspResponse", () => {
  test("reads good", () => {
    const result = parseOcspResponse(
      ocspResponse(encodeDer(CONTEXT_0_IMPLICIT)),
      root,
    );

    expect(result.state).toBe("good");
    expect(result.signatureValid).toBe(false);
  });

  test("reads revoked", () => {
    const revoked = encodeDer(
      CONTEXT_1_CONSTRUCTED,
      encodeDer(TAG_UTC_TIME, Buffer.from("261129205146Z", "ascii")),
    );

    expect(parseOcspResponse(ocspResponse(revoked), root).state).toBe(
      "revoked",
    );
  });

  test("rejects a responder error", () => {
    const failure = encodeDer(
      TAG_SEQUENCE,
      encodeDer(TAG_ENUMERATED, Buffer.from([6])),
    );

    expect(() => parseOcspResponse(failure, root)).toThrow(
      "OCSP responder status 06",
    );
  });
});

describe("parseCrl", () => {
  const thisUpdate = encodeDer(
    TAG_UTC_TIME,
    Buffer.from("261129205146Z", "ascii"),
  );
  const nextUpdate = encodeDer(
    TAG_UTC_TIME,
    Buffer.from("261202205146Z", "ascii"),
  );
  const algorithm = encodeDer(TAG_SEQUENCE, encodeOid("1.2.840.10045.4.3.2"));

  function crl(revokedSerials: Buffer[]): Buffer {
    const revoked =
      revokedSerials.length === 0
        ? []
        : [
            encodeDer(
              TAG_SEQUENCE,
              ...revokedSerials.map((serial) =>
                encodeDer(
                  TAG_SEQUENCE,
                  encodeDer(TAG_INTEGER, serial),
                  thisUpdate,
                ),
              ),
            ),
          ];

    return encodeDer(
      TAG_SEQUENCE,
      encodeDer(
        TAG_SEQUENCE,
        encodeDer(TAG_INTEGER, Buffer.from([1])),
        algorithm,
        encodeDer(TAG_SEQUENCE),
        thisUpdate,
        nextUpdate,
        ...revoked,
      ),
      algorithm,
      signatureMarker,
    );
  }

  test("lists revoked serials and the next update", () => {
    const list = parseCrl(
      crl([Buffer.from([0, 0xab]), Buffer.from([7])]),
      root,
    );

    expect([...list.revokedSerials].sort()).toEqual(["7", "AB"]);
    expect(list.nextUpdate?.toISOString()).toBe("2026-12-02T20:51:46.000Z");
    expect(list.signatureValid).toBe(false);
  });

  test("an empty list has no revoked serials", () => {
    expect(parseCrl(crl([]), root).revokedSerials.size).toBe(0);
  });
});
