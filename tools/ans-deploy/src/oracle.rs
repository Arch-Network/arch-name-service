use anyhow::{anyhow, bail, Context, Result};
use arch_program::pubkey::Pubkey;
use arch_sdk::blocking::ArchRpcClient;

/// Live Arch Prime mainnet `Arch oracle` program (`112d6705…b286`).
pub const ARCH_ORACLE_PROGRAM_ID: [u8; 32] = [
    0x11, 0x2d, 0x67, 0x05, 0xc1, 0x13, 0xb5, 0xbb, 0xae, 0x33, 0x51, 0x71, 0x11, 0xac, 0xce, 0x68,
    0x89, 0x05, 0xaf, 0xef, 0xcf, 0xe5, 0x8f, 0xd9, 0x99, 0x60, 0x9e, 0x79, 0x43, 0x3e, 0xb2, 0x86,
];

/// Live Arch Prime mainnet `Arch oracle` BTC/USD `PriceFeed` account (`790f8076…d595`).
pub const ARCH_ORACLE_BTC_USD_FEED: [u8; 32] = [
    0x79, 0x0f, 0x80, 0x76, 0x5f, 0xb5, 0x9b, 0xa6, 0x64, 0x9d, 0x5f, 0x07, 0x04, 0xd2, 0xb4, 0xd5,
    0x63, 0xa5, 0x50, 0x6d, 0x17, 0x1c, 0x3f, 0x2d, 0xa0, 0x81, 0xfe, 0xf0, 0x49, 0x77, 0xd5, 0x95,
];

/// Anchor/Satellite discriminator for `Arch oracle` `PriceFeed` accounts.
pub const ARCH_ORACLE_FEED_DISCRIMINATOR: [u8; 8] = [0xbd, 0x67, 0xfc, 0x17, 0x98, 0x23, 0xf3, 0x9c];

/// Live Arch Prime mainnet `DIA oracle` program (`54574059…4fe0`).
pub const DIA_ORACLE_PROGRAM_ID: [u8; 32] = [
    0x54, 0x57, 0x40, 0x59, 0x07, 0x56, 0x8a, 0x5e, 0xc9, 0x9f, 0xfc, 0x5c, 0x5e, 0x4d, 0xff, 0xc7,
    0x41, 0xe5, 0xd3, 0x1d, 0x72, 0xac, 0x51, 0xc0, 0x26, 0x5c, 0x7f, 0xc0, 0x62, 0x4d, 0x4f, 0xe0,
];

/// Live Arch Prime mainnet `DIA oracle` `BTC/USD` account (`5cf8ba6d…467d`).
pub const DIA_ORACLE_BTC_USD_FEED: [u8; 32] = [
    0x5c, 0xf8, 0xba, 0x6d, 0xce, 0x94, 0xe6, 0x0a, 0x6d, 0x80, 0xb3, 0xe4, 0x69, 0xbf, 0x03, 0x46,
    0x8c, 0x22, 0xa7, 0x36, 0x1f, 0x61, 0x8b, 0xbc, 0xfb, 0x6a, 0x6c, 0x02, 0xf2, 0xa5, 0x46, 0x7d,
];

const ARCH_ORACLE_MAX_AGE_SECS: i64 = 15 * 60;
const DIA_ORACLE_MAX_AGE_SECS: i64 = 30 * 60;
const MIN_SANE_BTC_USD: f64 = 1_000.0;
const MAX_SANE_BTC_USD: f64 = 10_000_000.0;
const DIA_VALUE_SCALE: f64 = 1e18;

#[derive(Clone, Debug, PartialEq)]
pub struct OracleQuote {
    pub source: &'static str,
    pub price_usd: f64,
    pub publish_time: i64,
}

/// Decodes an Arch Prime `Arch oracle` `PriceFeed` account payload:
/// `discriminator[8] || price: i64 || conf: u64 || ema_price: i64 || ema_conf: u64 || publish_time: i64 || sequence: u64 || expo: i32`.
pub fn decode_arch_oracle_feed(data: &[u8]) -> Result<OracleQuote> {
    let body = data
        .strip_prefix(&ARCH_ORACLE_FEED_DISCRIMINATOR)
        .ok_or_else(|| anyhow!("Arch oracle feed discriminator mismatch"))?;
    if body.len() < 60 {
        bail!("Arch oracle feed payload too short ({} bytes)", data.len());
    }
    let price = i64::from_le_bytes(body[0..8].try_into().unwrap());
    let publish_time = i64::from_le_bytes(body[32..40].try_into().unwrap());
    let expo = i32::from_le_bytes(body[56..60].try_into().unwrap());
    if price <= 0 {
        bail!("Arch oracle price must be positive (got {price})");
    }
    if !(-18..=0).contains(&expo) {
        bail!("Arch oracle exponent out of range (got {expo})");
    }
    if publish_time <= 0 {
        bail!("Arch oracle publish_time must be positive (got {publish_time})");
    }
    let price_usd = (price as f64) * 10f64.powi(expo);
    Ok(OracleQuote {
        source: "arch-oracle",
        price_usd,
        publish_time,
    })
}

/// Decodes an Arch Prime `DIA oracle` Borsh account payload:
/// `version: u8 || symbol: String (u32 len + utf8) || timestamp: u128 || value: u128 (× 1e18) || ...`.
pub fn decode_dia_oracle_btc_usd(data: &[u8]) -> Result<OracleQuote> {
    if data.len() < 5 {
        bail!("DIA oracle payload too short ({} bytes)", data.len());
    }
    let sym_len = u32::from_le_bytes(data[1..5].try_into().unwrap()) as usize;
    let sym_end = 5usize
        .checked_add(sym_len)
        .ok_or_else(|| anyhow!("DIA symbol length overflow"))?;
    let fields_end = sym_end
        .checked_add(32)
        .ok_or_else(|| anyhow!("DIA fields length overflow"))?;
    if data.len() < fields_end {
        bail!("DIA oracle payload truncated ({} bytes)", data.len());
    }
    let symbol = std::str::from_utf8(&data[5..sym_end]).context("DIA symbol invalid utf-8")?;
    if symbol != "BTC/USD" {
        bail!("DIA oracle symbol mismatch: expected BTC/USD, got {symbol}");
    }
    let timestamp = u128::from_le_bytes(data[sym_end..sym_end + 16].try_into().unwrap());
    let value = u128::from_le_bytes(data[sym_end + 16..sym_end + 32].try_into().unwrap());
    if value == 0 {
        bail!("DIA oracle value is zero");
    }
    let publish_time = i64::try_from(timestamp).context("DIA timestamp overflows i64")?;
    let price_usd = (value as f64) / DIA_VALUE_SCALE;
    Ok(OracleQuote {
        source: "dia-oracle",
        price_usd,
        publish_time,
    })
}

fn validate_quote(quote: OracleQuote, now_unix: i64, max_age_secs: i64) -> Result<OracleQuote> {
    if !quote.price_usd.is_finite()
        || quote.price_usd < MIN_SANE_BTC_USD
        || quote.price_usd > MAX_SANE_BTC_USD
    {
        bail!(
            "{} BTC/USD price ${:.2} outside sanity bounds [${:.0}, ${:.0}]",
            quote.source,
            quote.price_usd,
            MIN_SANE_BTC_USD,
            MAX_SANE_BTC_USD
        );
    }
    let age = now_unix.saturating_sub(quote.publish_time);
    if age > max_age_secs {
        bail!(
            "{} BTC/USD feed is stale ({age}s old > max {max_age_secs}s)",
            quote.source
        );
    }
    Ok(quote)
}

/// Reads the live BTC/USD quote from Arch Prime's mainnet on-chain oracles.
/// Primary: Arch oracle (`790f8076…`). Fallback: DIA oracle (`5cf8ba6d…`).
pub fn fetch_mainnet_btc_usd(client: &ArchRpcClient, now_unix: i64) -> Result<OracleQuote> {
    let arch_err = match read_arch_oracle(client, now_unix) {
        Ok(quote) => return Ok(quote),
        Err(err) => err,
    };
    eprintln!("Primary Arch oracle unavailable ({arch_err:#}); falling back to DIA oracle…");
    read_dia_oracle(client, now_unix).with_context(|| {
        format!("both Arch Prime mainnet oracles failed (arch-oracle: {arch_err:#})")
    })
}

fn read_arch_oracle(client: &ArchRpcClient, now_unix: i64) -> Result<OracleQuote> {
    let feed = Pubkey::new_from_array(ARCH_ORACLE_BTC_USD_FEED);
    let expected_owner = Pubkey::new_from_array(ARCH_ORACLE_PROGRAM_ID);
    let account = client
        .read_account_info(feed)
        .context("read Arch oracle BTC/USD feed")?;
    if account.owner != expected_owner {
        bail!(
            "Arch oracle feed owner mismatch: expected {}, got {}",
            expected_owner,
            account.owner
        );
    }
    let quote = decode_arch_oracle_feed(&account.data)?;
    validate_quote(quote, now_unix, ARCH_ORACLE_MAX_AGE_SECS)
}

fn read_dia_oracle(client: &ArchRpcClient, now_unix: i64) -> Result<OracleQuote> {
    let feed = Pubkey::new_from_array(DIA_ORACLE_BTC_USD_FEED);
    let expected_owner = Pubkey::new_from_array(DIA_ORACLE_PROGRAM_ID);
    let account = client
        .read_account_info(feed)
        .context("read DIA oracle BTC/USD feed")?;
    if account.owner != expected_owner {
        bail!(
            "DIA oracle feed owner mismatch: expected {}, got {}",
            expected_owner,
            account.owner
        );
    }
    let quote = decode_dia_oracle_btc_usd(&account.data)?;
    validate_quote(quote, now_unix, DIA_ORACLE_MAX_AGE_SECS)
}

/// Converts a 6-decimal USD fee (`usdt_fee_base_units`, e.g. `1_000_000` = `$1.00`)
/// into 8-decimal `aBTC` satoshis at `btc_usd` price.
pub fn compute_abtc_fee_sats(usdt_fee_base_units: u64, btc_usd: f64) -> Result<u64> {
    if usdt_fee_base_units == 0 {
        return Ok(0);
    }
    if !btc_usd.is_finite() || btc_usd <= 0.0 {
        bail!("invalid BTC/USD price: {btc_usd}");
    }
    // usd = usdt_fee / 1e6; sats = usd * 1e8 / btc_usd = usdt_fee * 100 / btc_usd
    let sats_f64 = ((usdt_fee_base_units as f64) * 100.0 / btc_usd).round();
    if !sats_f64.is_finite() || sats_f64 < 1.0 || sats_f64 > (u64::MAX as f64) {
        bail!("computed aBTC fee out of range: {sats_f64}");
    }
    Ok(sats_f64 as u64)
}

/// Returns `(should_update, drift_bps)` comparing `target` against `current`.
pub fn check_drift_bps(current: u64, target: u64, min_drift_bps: u64) -> (bool, u64) {
    if current == 0 {
        return (target > 0, u64::MAX);
    }
    let diff = current.abs_diff(target) as u128;
    let drift_bps = ((diff * 10_000) / (current as u128)) as u64;
    (drift_bps >= min_drift_bps, drift_bps)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_arch_oracle_btc_usd_feed() {
        // Real 72-byte prefix captured from live mainnet Arch oracle BTC/USD feed 790f8076…d595.
        let hex = "bd67fc179823f39c009359b72ef59600e0e9ad2aa5260000df968ba062c19700f159cb6be32600004c2f146b0000000091ac000000000000fc35000000000000f4ffffff100e0000";
        let data: Vec<u8> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();

        let q = decode_arch_oracle_feed(&data).unwrap();
        assert_eq!(q.source, "arch-oracle");
        assert!((q.price_usd - 42_490.8275).abs() < 1e-4);
        assert_eq!(q.publish_time, 1_796_484_940);
    }

    #[test]
    fn decodes_dia_oracle_btc_usd_feed() {
        let mut data = Vec::new();
        data.push(1u8); // version
        let sym = b"BTC/USD";
        data.extend_from_slice(&(sym.len() as u32).to_le_bytes());
        data.extend_from_slice(sym);
        data.extend_from_slice(&1_796_484_408u128.to_le_bytes());
        let value = 42_744_196_400_000_000_000_000u128; // 42744.1964 * 1e18
        data.extend_from_slice(&value.to_le_bytes());
        data.extend_from_slice(&[0u8; 64]);

        let q = decode_dia_oracle_btc_usd(&data).unwrap();
        assert_eq!(q.source, "dia-oracle");
        assert!((q.price_usd - 42_744.1964).abs() < 1e-3);
        assert_eq!(q.publish_time, 1_796_484_408);
    }

    #[test]
    fn rejects_stale_or_insane_quotes() {
        let stale = OracleQuote {
            source: "arch-oracle",
            price_usd: 50_000.0,
            publish_time: 1_000,
        };
        assert!(validate_quote(stale, 1_000 + ARCH_ORACLE_MAX_AGE_SECS + 1, ARCH_ORACLE_MAX_AGE_SECS).is_err());

        let zero_price = OracleQuote {
            source: "arch-oracle",
            price_usd: 10.0,
            publish_time: 1_000,
        };
        assert!(validate_quote(zero_price, 1_005, ARCH_ORACLE_MAX_AGE_SECS).is_err());
    }

    #[test]
    fn computes_abtc_fee_sats_and_drift() {
        assert_eq!(compute_abtc_fee_sats(1_000_000, 42_922.48).unwrap(), 2330);
        assert_eq!(compute_abtc_fee_sats(1_000_000, 100_000.0).unwrap(), 1000);
        assert_eq!(compute_abtc_fee_sats(0, 50_000.0).unwrap(), 0);

        // 4.9% drift -> no update at 5% (500 bps) threshold
        assert_eq!(check_drift_bps(2000, 2098, 500), (false, 490));
        // 5.0% drift -> update
        assert_eq!(check_drift_bps(2000, 2100, 500), (true, 500));
        // Unset (0) -> always update
        assert_eq!(check_drift_bps(0, 2330, 500), (true, u64::MAX));
    }
}
