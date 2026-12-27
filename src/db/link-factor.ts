/**
 * HOW FAR AWAY THE DATABASE IS, as one number: 1 beside it, more where
 * DB_TX_TIMEOUT_MS says that every statement has an ocean to cross. What somebody may
 * wait for is multiplied by it, whoever sets the limit (`./with-tenant`, `./pool`), so
 * that the limits keep their order: a transaction gives up before the pool it asked does.
 */
export const BASE_TX_TIMEOUT_MS = 5000;
export const DEFAULT_TX_TIMEOUT_MS = Number(process.env["DB_TX_TIMEOUT_MS"]) || BASE_TX_TIMEOUT_MS;
export const LINK_FACTOR = DEFAULT_TX_TIMEOUT_MS / BASE_TX_TIMEOUT_MS;
/** What a transaction waits to be given its connection (`txOptions`, `./with-tenant`, says why). */
export const TX_MAX_WAIT_MS = Math.round(5000 * LINK_FACTOR);
