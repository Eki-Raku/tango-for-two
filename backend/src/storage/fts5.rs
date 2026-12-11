use rusqlite::{functions::FunctionFlags, Connection, Result};

pub use t2_rules::search::{cjk_unigram_tokenize, is_cjk_char};

/// Registers the deterministic scalar function `t2_cjk_unigram` in SQLite.
pub fn register_cjk_unigram_function(conn: &Connection) -> Result<()> {
    conn.create_scalar_function(
        "t2_cjk_unigram",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            let val = ctx.get::<String>(0)?;
            Ok(cjk_unigram_tokenize(&val))
        },
    )
}
