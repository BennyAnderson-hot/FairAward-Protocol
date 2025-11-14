import { describe, it, expect, beforeEach } from "vitest";
import { createHash } from "crypto";

const ERR_TENDER_NOT_FOUND = 2n;
const ERR_COMMITMENT_NOT_FOUND = 3n;
const ERR_NOT_IN_REVEAL_PHASE = 4n;
const ERR_ALREADY_REVEALED = 5n;
const ERR_HASH_MISMATCH = 6n;
const ERR_INVALID_BID_VALUE = 7n;
const ERR_INVALID_NONCE = 8n;
const ERR_INVALID_STATUS = 9n;
const ERR_METADATA_TOO_LARGE = 10n;

interface TenderData {
  revealStart: bigint;
  revealEnd: bigint;
  minBid: bigint | null;
  maxBid: bigint | null;
  status: string;
}

interface CommitmentData {
  commitHash: Buffer;
  stake: bigint;
}

interface RevealedBid {
  bidValue: bigint;
  nonce: Buffer;
  metadata: Buffer | null;
  revealedAt: bigint;
}

function toConsensusBuff(value: bigint): Buffer {
  const buf = Buffer.alloc(16);
  let temp = value;
  for (let i = 15; i >= 0; i--) {
    buf[i] = Number(temp & 0xffn);
    temp >>= 8n;
  }
  return buf;
}

class BidRevealMock {
  revealedBids = new Map<string, RevealedBid>();
  tenders = new Map<bigint, TenderData>();
  commitments = new Map<string, CommitmentData>();
  blockHeight: bigint = 100n;
  caller: string = "ST1BIDDER";

  setBlockHeight(height: bigint) {
    this.blockHeight = height;
  }

  setCaller(caller: string) {
    this.caller = caller;
  }

  setTender(id: bigint, data: TenderData) {
    this.tenders.set(id, data);
  }

  setCommitment(tenderId: bigint, bidder: string, hash: Buffer, stake: bigint) {
    this.commitments.set(`${tenderId}-${bidder}`, { commitHash: hash, stake });
  }

  revealBid(
    tenderId: bigint,
    bidValue: bigint,
    nonce: Buffer,
    metadata: Buffer | null
  ): { ok: boolean; value: true | bigint } {
    const key = `${tenderId}-${this.caller}`;

    if (this.revealedBids.has(key)) {
      return { ok: false, value: ERR_ALREADY_REVEALED };
    }

    const tender = this.tenders.get(tenderId);
    if (!tender) {
      return { ok: false, value: ERR_TENDER_NOT_FOUND };
    }

    if (this.blockHeight < tender.revealStart || this.blockHeight > tender.revealEnd) {
      return { ok: false, value: ERR_NOT_IN_REVEAL_PHASE };
    }

    if (tender.status !== "reveal") {
      return { ok: false, value: ERR_INVALID_STATUS };
    }

    const commit = this.commitments.get(key);
    if (!commit) {
      return { ok: false, value: ERR_COMMITMENT_NOT_FOUND };
    }

    if (bidValue <= 0n) {
      return { ok: false, value: ERR_INVALID_BID_VALUE };
    }

    if (tender.minBid !== null && bidValue < tender.minBid) {
      return { ok: false, value: ERR_INVALID_BID_VALUE };
    }

    if (tender.maxBid !== null && bidValue > tender.maxBid) {
      return { ok: false, value: ERR_INVALID_BID_VALUE };
    }

    if (nonce.length !== 32 || nonce.every(b => b === 0)) {
      return { ok: false, value: ERR_INVALID_NONCE };
    }

    if (metadata !== null && metadata.length > 512) {
      return { ok: false, value: ERR_METADATA_TOO_LARGE };
    }

    const preimage = Buffer.concat([
      toConsensusBuff(bidValue),
      nonce,
      metadata || Buffer.alloc(0),
    ]);
    const calculated = createHash("sha256").update(preimage).digest();

    if (!calculated.equals(commit.commitHash)) {
      return { ok: false, value: ERR_HASH_MISMATCH };
    }

    this.revealedBids.set(key, {
      bidValue,
      nonce,
      metadata,
      revealedAt: this.blockHeight,
    });

    return { ok: true, value: true };
  }

  getRevealedBid(tenderId: bigint, bidder: string) {
    return this.revealedBids.get(`${tenderId}-${bidder}`) || null;
  }

  hasRevealed(tenderId: bigint, bidder: string) {
    return this.revealedBids.has(`${tenderId}-${bidder}`);
  }

  reset() {
    this.revealedBids.clear();
    this.tenders.clear();
    this.commitments.clear();
    this.blockHeight = 100n;
    this.caller = "ST1BIDDER";
  }
}

describe("BidReveal.clar - comprehensive mock tests", () => {
  let mock: BidRevealMock;

  beforeEach(() => {
    mock = new BidRevealMock();
    mock.reset();
  });

  it("reveals bid successfully - no metadata", () => {
    const tenderId = 1n;
    const bidValue = 1000n;
    const nonce = Buffer.alloc(32, 1);
    const metadata = null;

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, metadata);
    expect(result).toEqual({ ok: true, value: true });

    const revealed = mock.getRevealedBid(tenderId, mock.caller);
    expect(revealed?.bidValue).toBe(bidValue);
    expect(revealed?.nonce).toEqual(nonce);
    expect(revealed?.metadata).toBeNull();
    expect(revealed?.revealedAt).toBe(150n);
  });

  it("reveals bid successfully - with metadata", () => {
    const tenderId = 1n;
    const bidValue = 2000n;
    const nonce = Buffer.alloc(32, 2);
    const metadata = Buffer.from("extra-proposal-data-hash-1234567890", "utf8");

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, metadata]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(160n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 1000n);

    const result = mock.revealBid(tenderId, bidValue, nonce, metadata);
    expect(result).toEqual({ ok: true, value: true });

    const revealed = mock.getRevealedBid(tenderId, mock.caller);
    expect(revealed?.metadata).toEqual(metadata);
  });

  it("allows reveal exactly at reveal-start", () => {
    const tenderId = 1n;
    const bidValue = 1500n;
    const nonce = Buffer.alloc(32, 3);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(100n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result.ok).toBe(true);
  });

  it("allows reveal exactly at reveal-end", () => {
    const tenderId = 1n;
    const bidValue = 1600n;
    const nonce = Buffer.alloc(32, 4);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(200n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result.ok).toBe(true);
  });

  it("rejects reveal before reveal-start", () => {
    const tenderId = 1n;
    const bidValue = 1000n;
    const nonce = Buffer.alloc(32, 5);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(99n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_NOT_IN_REVEAL_PHASE });
  });

  it("rejects reveal after reveal-end", () => {
    const tenderId = 1n;
    const bidValue = 1000n;
    const nonce = Buffer.alloc(32, 6);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(201n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_NOT_IN_REVEAL_PHASE });
  });

  it("rejects when tender not found", () => {
    const result = mock.revealBid(99n, 1000n, Buffer.alloc(32, 7), null);
    expect(result).toEqual({ ok: false, value: ERR_TENDER_NOT_FOUND });
  });

  it("rejects when commitment not found", () => {
    mock.setBlockHeight(150n);
    mock.setTender(1n, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });

    const result = mock.revealBid(1n, 1000n, Buffer.alloc(32, 8), null);
    expect(result).toEqual({ ok: false, value: ERR_COMMITMENT_NOT_FOUND });
  });

  it("rejects hash mismatch", () => {
    const tenderId = 1n;
    const bidValue = 1000n;
    const nonce = Buffer.alloc(32, 9);

    const wrongHash = Buffer.alloc(32, 0xff);

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, wrongHash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_HASH_MISMATCH });
  });

  it("rejects already revealed bid", () => {
    const tenderId = 1n;
    const bidValue = 1000n;
    const nonce = Buffer.alloc(32, 10);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    mock.revealBid(tenderId, bidValue, nonce, null);
    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_ALREADY_REVEALED });
  });

  it("rejects zero bid value", () => {
    const tenderId = 1n;
    const nonce = Buffer.alloc(32, 11);

    const preimage = Buffer.concat([toConsensusBuff(0n), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, 0n, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_INVALID_BID_VALUE });
  });

  it("rejects bid below min-bid", () => {
    const tenderId = 1n;
    const bidValue = 400n;
    const nonce = Buffer.alloc(32, 12);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: 500n, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_INVALID_BID_VALUE });
  });

  it("rejects bid above max-bid", () => {
    const tenderId = 1n;
    const bidValue = 1500n;
    const nonce = Buffer.alloc(32, 13);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: 1000n, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_INVALID_BID_VALUE });
  });

  it("rejects all-zero nonce", () => {
    const tenderId = 1n;
    const bidValue = 1000n;
    const nonce = Buffer.alloc(32, 0);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_INVALID_NONCE });
  });

  it("rejects metadata larger than 512 bytes", () => {
    const tenderId = 1n;
    const bidValue = 1000n;
    const nonce = Buffer.alloc(32, 14);
    const metadata = Buffer.alloc(513, 0xff);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, metadata]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, metadata);
    expect(result).toEqual({ ok: false, value: ERR_METADATA_TOO_LARGE });
  });

  it("rejects when tender status is not reveal", () => {
    const tenderId = 1n;
    const bidValue = 1000n;
    const nonce = Buffer.alloc(32, 15);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "submission" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    const result = mock.revealBid(tenderId, bidValue, nonce, null);
    expect(result).toEqual({ ok: false, value: ERR_INVALID_STATUS });
  });

  it("supports multiple different bidders on same tender", () => {
    const tenderId = 1n;

    const bidder1Nonce = Buffer.alloc(32, 16);
    const bidder1Value = 1000n;
    const bidder1Preimage = Buffer.concat([toConsensusBuff(bidder1Value), bidder1Nonce, Buffer.alloc(0)]);
    const bidder1Hash = createHash("sha256").update(bidder1Preimage).digest();

    const bidder2Nonce = Buffer.alloc(32, 17);
    const bidder2Value = 900n;
    const bidder2Preimage = Buffer.concat([toConsensusBuff(bidder2Value), bidder2Nonce, Buffer.alloc(0)]);
    const bidder2Hash = createHash("sha256").update(bidder2Preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, "ST1BIDDER", bidder1Hash, 500n);
    mock.setCommitment(tenderId, "ST2BIDDER", bidder2Hash, 600n);

    mock.setCaller("ST1BIDDER");
    expect(mock.revealBid(tenderId, bidder1Value, bidder1Nonce, null)).toEqual({ ok: true, value: true });

    mock.setCaller("ST2BIDDER");
    expect(mock.revealBid(tenderId, bidder2Value, bidder2Nonce, null)).toEqual({ ok: true, value: true });

    expect(mock.hasRevealed(tenderId, "ST1BIDDER")).toBe(true);
    expect(mock.hasRevealed(tenderId, "ST2BIDDER")).toBe(true);
  });

  it("read-only functions work correctly", () => {
    const tenderId = 1n;
    const bidValue = 1200n;
    const nonce = Buffer.alloc(32, 18);

    const preimage = Buffer.concat([toConsensusBuff(bidValue), nonce, Buffer.alloc(0)]);
    const hash = createHash("sha256").update(preimage).digest();

    mock.setBlockHeight(150n);
    mock.setTender(tenderId, { revealStart: 100n, revealEnd: 200n, minBid: null, maxBid: null, status: "reveal" });
    mock.setCommitment(tenderId, mock.caller, hash, 500n);

    mock.revealBid(tenderId, bidValue, nonce, null);

    const revealed = mock.getRevealedBid(tenderId, mock.caller);
    expect(revealed?.bidValue).toBe(bidValue);
    expect(mock.hasRevealed(tenderId, mock.caller)).toBe(true);
  });
});