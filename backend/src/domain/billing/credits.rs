use std::{fmt, str::FromStr};

use jiff::Timestamp;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use thiserror::Error;

const SCALE: u128 = 100_000_000;
const MAX_ATOMS: u128 = 100_000_000_000_000_000_000 * SCALE;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Error)]
pub enum CreditError {
    #[error("credits_invalid")]
    InvalidAmount,
}

/// Nonnegative decimal with eight fractional places. Wire amounts use strings.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub struct Credits(u128);

impl Credits {
    pub const ZERO: Self = Self(0);

    /// Read a decimal text or exact JSON number. Never convert through a float.
    pub fn from_json(value: &serde_json::Value) -> Result<Self, CreditError> {
        match value {
            serde_json::Value::String(text) => text.parse(),
            serde_json::Value::Number(number) => number.to_string().parse(),
            _ => Err(CreditError::InvalidAmount),
        }
    }
}

impl FromStr for Credits {
    type Err = CreditError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let invalid = CreditError::InvalidAmount;
        // Decimal accepts surrounding space, negative zero, trailing fractional
        // zeros and scientific notation. Normalize before checking exact precision.
        let value = value.trim();
        let negative = value.starts_with('-');
        let unsigned = value.strip_prefix(['+', '-']).unwrap_or(value);
        let (mantissa, exponent) = match unsigned.split_once(['e', 'E']) {
            Some((mantissa, exponent)) => (mantissa, exponent.parse::<i64>().map_err(|_| invalid)?),
            None => (unsigned, 0),
        };
        let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
        if (whole.is_empty() && fraction.is_empty())
            || !whole
                .bytes()
                .chain(fraction.bytes())
                .all(|byte| byte.is_ascii_digit())
        {
            return Err(invalid);
        }
        let digits = format!("{whole}{fraction}");
        let significant = digits.trim_start_matches('0');
        if significant.is_empty() {
            return Ok(Self::ZERO);
        }
        if negative {
            return Err(invalid);
        }
        let normalized = significant.trim_end_matches('0');
        let insignificant_zeros =
            i64::try_from(significant.len() - normalized.len()).map_err(|_| invalid)?;
        let fractional_digits = i64::try_from(fraction.len()).map_err(|_| invalid)?;
        let shift = exponent
            .checked_add(8)
            .and_then(|value| value.checked_sub(fractional_digits))
            .and_then(|value| value.checked_add(insignificant_zeros))
            .filter(|value| (0..=28).contains(value))
            .ok_or(invalid)?;
        let amount = normalized.parse::<u128>().map_err(|_| invalid)?;
        let atoms = amount
            .checked_mul(10_u128.pow(shift as u32))
            .ok_or(invalid)?;
        (atoms <= MAX_ATOMS).then_some(Self(atoms)).ok_or(invalid)
    }
}

impl fmt::Display for Credits {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}.{:08}", self.0 / SCALE, self.0 % SCALE)
    }
}

impl Serialize for Credits {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Credits {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        text.parse().map_err(serde::de::Error::custom)
    }
}

/// Cloud ledger amounts and the independently observed gateway balance.
#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize)]
pub struct CreditCycle {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<i64>,
    pub starts_at: Timestamp,
    pub ends_at: Timestamp,
    pub grant: Credits,
    pub settled: Credits,
    pub configured: bool,
    #[serde(default)]
    pub ledger_remaining: Option<Credits>,
    #[serde(default)]
    pub available: Option<Credits>,
    #[serde(default)]
    pub balance_state: Option<String>,
    #[serde(default)]
    pub balance_as_of: Option<Timestamp>,
}
