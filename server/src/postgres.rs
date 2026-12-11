pub use sqlx_core::{
    error::Error, query::query, query_as::query_as, query_scalar::query_scalar, raw_sql::raw_sql,
    row::Row,
};
pub use sqlx_postgres::{PgConnection, PgExecutor, PgListener, PgPool, PgPoolOptions, PgRow};

/// 游标分页只在同一条查询中选择固定顺序，保留索引可用的 ORDER BY。
pub fn cursor_order(template: &str, forward: bool) -> String {
    template.replace("{direction}", if forward { "ASC" } else { "DESC" })
}
