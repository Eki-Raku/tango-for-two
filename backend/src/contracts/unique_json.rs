use std::collections::BTreeMap;

use serde::{
    de::{MapAccess, Visitor},
    Deserializer,
};
use serde_json::{value::RawValue, Map, Value};

pub(crate) fn parse_unique(raw: &RawValue, depth: usize) -> serde_json::Result<Value> {
    if depth >= 128 {
        return Err(serde::de::Error::custom("JSON too deep"));
    }
    match raw.get().as_bytes().first() {
        Some(b'{') => {
            struct UniqueMap;
            impl<'de> Visitor<'de> for UniqueMap {
                type Value = BTreeMap<String, &'de RawValue>;
                fn expecting(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    out.write_str("JSON object")
                }
                fn visit_map<M: MapAccess<'de>>(
                    self,
                    mut input: M,
                ) -> std::result::Result<Self::Value, M::Error> {
                    let mut result = BTreeMap::new();
                    while let Some((key, value)) = input.next_entry::<String, &RawValue>()? {
                        if result.insert(key, value).is_some() {
                            return Err(serde::de::Error::custom("duplicate JSON key"));
                        }
                    }
                    Ok(result)
                }
            }
            let children =
                serde_json::Deserializer::from_str(raw.get()).deserialize_map(UniqueMap)?;
            let mut values = Map::new();
            for (key, value) in children {
                values.insert(key, parse_unique(value, depth + 1)?);
            }
            Ok(Value::Object(values))
        }
        Some(b'[') => serde_json::from_str::<Vec<&RawValue>>(raw.get())?
            .into_iter()
            .map(|entry| parse_unique(entry, depth + 1))
            .collect::<serde_json::Result<Vec<_>>>()
            .map(Value::Array),
        _ => serde_json::from_str(raw.get()),
    }
}
