(define-constant ERR-UNAUTHORIZED u1)
(define-constant ERR-TENDER-NOT-FOUND u2)
(define-constant ERR-COMMITMENT-NOT-FOUND u3)
(define-constant ERR-NOT-IN-REVEAL-PHASE u4)
(define-constant ERR-ALREADY-REVEALED u5)
(define-constant ERR-HASH-MISMATCH u6)
(define-constant ERR-INVALID-BID-VALUE u7)
(define-constant ERR-INVALID-NONCE u8)
(define-constant ERR-INVALID-STATUS u9)
(define-constant ERR-METADATA-TOO-LARGE u10)
(define-constant ERR-INVALID-TENDER-DATA u11)

(define-constant REVEAL-STATUS "reveal")

(define-map revealed-bids
  { tender-id: uint, bidder: principal }
  { bid-value: uint, nonce: (buff 32), metadata: (optional (buff 512)), revealed-at: uint }
)

(define-trait tender-trait
  ((get-tender (uint) (response {
      reveal-start: uint,
      reveal-end: uint,
      min-bid: (optional uint),
      max-bid: (optional uint),
      status: (string-ascii 20)
    } uint)))
)

(define-trait commitment-trait
  ((get-commitment (uint principal) (response { commit-hash: (buff 32), stake: uint } uint)))
)

(define-private (validate-reveal-phase (start uint) (end uint))
  (and (>= block-height start) (<= block-height end))
)

(define-private (validate-bid-value (value uint) (min-opt (optional uint)) (max-opt (optional uint)))
  (let ((valid-min (match min-opt min-val (>= value min-val) true))
        (valid-max (match max-opt max-val (<= value max-val) true)))
    (and (> value u0) valid-min valid-max))
)

(define-private (validate-nonce (nonce (buff 32)))
  (not (is-eq nonce 0x0000000000000000000000000000000000000000000000000000000000000000))
)

(define-private (validate-metadata (metadata (optional (buff 512))))
  (match metadata
    data (<= (len data) u512)
    true)
)

(define-private (compute-bid-hash (value uint) (nonce (buff 32)) (metadata (optional (buff 512))))
  (sha256
    (concat
      (concat
        (unwrap-panic (to-consensus-buff? value))
        nonce)
      (default-to 0x metadata)))
)

(define-public (reveal-bid
  (tender-id uint)
  (bid-value uint)
  (nonce (buff 32))
  (metadata (optional (buff 512)))
  (tender <tender-trait>)
  (commitment <commitment-trait>))
  (let (
        (bidder tx-sender)
        (tender-data (try! (contract-call? tender get-tender tender-id)))
        (commit-data (try! (contract-call? commitment get-commitment tender-id bidder)))
        (calculated-hash (compute-bid-hash bid-value nonce metadata))
      )
    (asserts! (is-eq (get status tender-data) REVEAL-STATUS) (err ERR-INVALID-STATUS))
    (asserts! (validate-reveal-phase (get reveal-start tender-data) (get reveal-end tender-data)) (err ERR-NOT-IN-REVEAL-PHASE))
    (asserts! (is-none (map-get? revealed-bids { tender-id: tender-id, bidder: bidder })) (err ERR-ALREADY-REVEALED))
    (asserts! (validate-bid-value bid-value (get min-bid tender-data) (get max-bid tender-data)) (err ERR-INVALID-BID-VALUE))
    (asserts! (validate-nonce nonce) (err ERR-INVALID-NONCE))
    (asserts! (validate-metadata metadata) (err ERR-METADATA-TOO-LARGE))
    (asserts! (is-eq calculated-hash (get commit-hash commit-data)) (err ERR-HASH-MISMATCH))
    (map-set revealed-bids
      { tender-id: tender-id, bidder: bidder }
      { bid-value: bid-value, nonce: nonce, metadata: metadata, revealed-at: block-height })
    (ok true))
)

(define-read-only (get-revealed-bid (tender-id uint) (bidder principal))
  (map-get? revealed-bids { tender-id: tender-id, bidder: bidder })
)

(define-read-only (has-revealed (tender-id uint) (bidder principal))
  (is-some (map-get? revealed-bids { tender-id: tender-id, bidder: bidder }))
)

(define-read-only (get-bid-value (tender-id uint) (bidder principal))
  (match (map-get? revealed-bids { tender-id: tender-id, bidder: bidder })
    bid (ok (get bid-value bid))
    (err ERR-COMMITMENT-NOT-FOUND))
)