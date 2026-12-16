// The Solana constants every module used to carry its own copy of: the token programs, the
// launchpad programs, wrapped SOL, the Jito tip accounts, and the shape of an address.
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const METADATA_PROGRAM = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
export const WSOL = "So11111111111111111111111111111111111111112";
export const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const BONK_PROGRAM = "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj";
export const KNOWN_POOLS = new Set([PUMP_PROGRAM]);
// Jito tip accounts: a transfer to one of them is a trader paying for inclusion
export const JITO_TIPS = new Set(["96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5", "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe", "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY", "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49", "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh", "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt", "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL", "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT"]);
export const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMint = s => typeof s === "string" && B58.test(s);
// the dexIds that are still a bonding curve (not bonded / migrated to a pool)
export const CURVE_DEX = /^(pumpfun|launchlab|moonshot|boop|bonk|believe)$/i;
// the token program a record's mint lives under: the chain read knows; else Jupiter's hint; else classic SPL
export const programOf = ({ chain = null, jup = null } = {}) => (chain?.ok !== false && chain?.program) || (/2022/.test(jup?.tokenProgram || "") ? TOKEN_2022 : TOKEN_PROGRAM);
