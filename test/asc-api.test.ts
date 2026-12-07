// asc-api.mjs の純関数のテスト。ネットワークは使わない。

import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { describe, it } from "node:test";

import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { createJwt, pickApiCreatedDevCertificates, pickInternalGroup, revokeApiDevCerts, selectCertificatesToRevoke, serialsFromPem } from "../ios/scripts/asc-api.mjs";

const g = (name: string, isInternalGroup: boolean) => ({ id: name, attributes: { name, isInternalGroup } });

describe("createJwt", () => {
  it("ES256の3部構成で、署名が公開鍵で検証できる", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" });
    const jwt = createJwt({ keyId: "KID", issuerId: "ISS", privateKeyPem: String(pem), now: 1_000_000 });
    const [h, p, s] = jwt.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(h ?? "", "base64url").toString()), { alg: "ES256", kid: "KID", typ: "JWT" });
    const payload = JSON.parse(Buffer.from(p ?? "", "base64url").toString());
    assert.equal(payload.iss, "ISS");
    assert.equal(payload.aud, "appstoreconnect-v1");
    assert.equal(payload.exp - payload.iat, 600);
    assert.ok(
      verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))
    );
  });
});

describe("pickInternalGroup", () => {
  it("名前指定があれば内部グループからその名前を選ぶ（外部グループは選ばない）", () => {
    assert.equal(pickInternalGroup([g("A", false), g("A", true), g("B", true)], "A").attributes.isInternalGroup, true);
  });
  it("名前が無くても内部グループが1つなら選べる", () => {
    assert.equal(pickInternalGroup([g("外部", false), g("自分", true)], "").id, "自分");
  });
  it("内部グループが複数で名前が無いと失敗する", () => {
    assert.throws(() => pickInternalGroup([g("A", true), g("B", true)], ""), /1つに決められません/);
  });
  it("指定した名前が無いと失敗する", () => {
    assert.throws(() => pickInternalGroup([g("A", true)], "Z"), /見つかりません/);
  });
});

describe("pickApiCreatedDevCertificates", () => {
  const c = (id: string, displayName: string, certificateType: string) => ({
    id,
    attributes: { displayName, name: `Apple Development: ${displayName}`, certificateType },
  });
  it("API作成のDevelopment証明書だけを選ぶ（自分用・Distributionは残す）", () => {
    const picked = pickApiCreatedDevCertificates([
      c("1", "Created via API", "DEVELOPMENT"),
      c("2", "Created via API", "IOS_DEVELOPMENT"),
      c("3", "Kazuki Guchi", "DEVELOPMENT"),
      c("4", "Created via API", "DISTRIBUTION"),
      c("5", "Created via API", "IOS_DISTRIBUTION"),
    ]);
    assert.deepEqual(picked.map((x: { id: string }) => x.id), ["1", "2"]);
  });
});

describe("selectCertificatesToRevoke（#1509）", () => {
  // 実在の証明書形式で確かめる。発行日時は openssl の -not_before 相当ではなく、現在発行したものを「新しい」とする
  function makePem(): string {
    return execFileSync(
      "sh",
      ["-c", 'openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout /dev/null -subj "/CN=t" -days 1 2>/dev/null'],
      { encoding: "utf8" }
    );
  }
  const pems = [makePem(), makePem()];
  const cert = (id: string, pem: string) => ({
    id,
    attributes: {
      displayName: "Created via API",
      certificateType: "DEVELOPMENT",
      certificateContent: pem.replace(/-----[A-Z ]+-----|\s/g, ""),
    },
  });
  const certs = [cert("a", pems[0]), cert("b", pems[1])];
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
  const now = Date.now();

  it("条件なしならAPI作成のDevelopment証明書すべて", () => {
    assert.deepEqual(ids(selectCertificatesToRevoke(certs)), ["a", "b"]);
  });
  it("min-age: 発行直後のものは残し、十分古いものだけ選ぶ", () => {
    assert.deepEqual(ids(selectCertificatesToRevoke(certs, { minAgeMinutes: 120, now })), []);
    assert.deepEqual(ids(selectCertificatesToRevoke(certs, { minAgeMinutes: 120, now: now + 3 * 3600_000 })), ["a", "b"]);
  });
  it("keychain: キーチェーンのPEMのシリアルに一致するものだけ選ぶ", () => {
    const serials = serialsFromPem(pems[0]);
    assert.equal(serials.size, 1);
    assert.deepEqual(ids(selectCertificatesToRevoke(certs, { keychainSerials: serials })), ["a"]);
    assert.deepEqual(ids(selectCertificatesToRevoke(certs, { keychainSerials: new Set() })), []);
  });
  it("読めない証明書は条件があれば消さない", () => {
    const broken = [{ id: "x", attributes: { displayName: "Created via API", certificateType: "DEVELOPMENT" } }];
    assert.deepEqual(ids(selectCertificatesToRevoke(broken, { minAgeMinutes: 1, now })), []);
    assert.deepEqual(ids(selectCertificatesToRevoke(broken, { keychainSerials: new Set(["1"]) })), []);
  });
  it("serialsFromPem は連結PEMの全件を読む", () => {
    assert.equal(serialsFromPem(pems[0] + pems[1]).size, 2);
    assert.ok(new X509Certificate(pems[0]).serialNumber);
  });
});

describe("revokeApiDevCerts（#1516）", () => {
  const cert = (id: string) => ({ id, attributes: { displayName: "Created via API", certificateType: "DEVELOPMENT" } });
  // DELETE が指定の HTTP ステータスで失敗する偽のクライアント
  const fakeClient = (failures: Record<string, number>, deleted: string[]) => ({
    async request(method: string, path: string) {
      if (method === "GET") return { data: [cert("a"), cert("b")] };
      const id = path.split("/").pop() ?? "";
      const status = failures[id];
      if (status) throw Object.assign(new Error(`HTTP ${status}`), { status });
      deleted.push(id);
      return {};
    },
  });

  it("別の実行が先に失効させた証明書（404）は飛ばして残りを失効させる", async () => {
    const deleted: string[] = [];
    await revokeApiDevCerts(fakeClient({ a: 404 }, deleted), {});
    assert.deepEqual(deleted, ["b"]);
  });
  it("404以外の失敗はそのまま例外にする", async () => {
    const deleted: string[] = [];
    await assert.rejects(revokeApiDevCerts(fakeClient({ a: 500 }, deleted), {}), /HTTP 500/);
    assert.deepEqual(deleted, []);
  });
});
