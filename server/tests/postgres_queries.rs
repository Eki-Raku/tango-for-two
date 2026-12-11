use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx_core::{column::Column, executor::Executor, type_info::TypeInfo, Either};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use syn::visit::Visit;
use syn::{Expr, ExprCall, Lit, LitStr};
use t2_server::{postgres::PgPoolOptions, store};

fn literal(expression: &Expr) -> Option<String> {
    match expression {
        Expr::Lit(value) => match &value.lit {
            Lit::Str(text) => Some(text.value()),
            _ => None,
        },
        _ => None,
    }
}

fn postgres_function(call: &ExprCall, name: &str) -> bool {
    let Expr::Path(function) = call.func.as_ref() else {
        return false;
    };
    let mut segments = function.path.segments.iter().rev();
    segments.next().is_some_and(|segment| segment.ident == name)
        && segments
            .next()
            .is_some_and(|segment| segment.ident == "postgres")
}

fn query_variants(expression: &Expr) -> Option<Vec<String>> {
    if let Some(sql) = literal(expression) {
        return Some(vec![sql]);
    }
    let Expr::Reference(reference) = expression else {
        return None;
    };
    let Expr::Call(call) = reference.expr.as_ref() else {
        return None;
    };
    if !postgres_function(call, "cursor_order") {
        return None;
    }
    let template = literal(call.args.first()?)?;
    Some(
        [true, false]
            .into_iter()
            .map(|forward| t2_server::postgres::cursor_order(&template, forward))
            .collect(),
    )
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
struct QueryDescription {
    parameters: Vec<String>,
    columns: Vec<(String, String)>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
struct QueryCatalog {
    schema: BTreeMap<String, String>,
    queries: BTreeMap<String, QueryDescription>,
}

#[derive(Default)]
struct Statements {
    queries: BTreeMap<String, (String, String)>,
    schema: BTreeMap<String, String>,
}

fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

struct Collector<'a> {
    source: &'a Path,
    root: &'a Path,
    statements: &'a mut Statements,
}

impl<'ast> Visit<'ast> for Collector<'_> {
    fn visit_expr_call(&mut self, call: &'ast ExprCall) {
        syn::visit::visit_expr_call(self, call);
        let Expr::Path(function) = call.func.as_ref() else {
            return;
        };
        let mut segments = function.path.segments.iter().rev();
        let (Some(method), Some(module)) = (segments.next(), segments.next()) else {
            return;
        };
        if module.ident != "postgres" {
            return;
        }
        let location = self.source.strip_prefix(self.root).unwrap().display();
        match method.ident.to_string().as_str() {
            "query" | "query_as" | "query_scalar" => {
                let queries = call
                    .args
                    .first()
                    .and_then(query_variants)
                    .unwrap_or_else(|| panic!("{location} 的运行期查询需要可提取的 SQL"));
                for sql in queries {
                    self.statements
                        .queries
                        .insert(digest(&sql), (location.to_string(), sql));
                }
            }
            "raw_sql" => {
                let Some(Expr::Macro(include)) = call.args.first() else {
                    panic!("{location} 的建表 SQL 需要直接引用结构文件");
                };
                assert!(include.mac.path.is_ident("include_str"), "{location}");
                let relative = syn::parse2::<LitStr>(include.mac.tokens.clone())
                    .unwrap()
                    .value();
                let path = self.source.parent().unwrap().join(relative);
                self.statements.schema.insert(
                    path.strip_prefix(self.root).unwrap().display().to_string(),
                    digest(fs::read(path).unwrap()),
                );
            }
            _ => (),
        }
    }
}

fn collect(root: &Path, directory: &Path, statements: &mut Statements) {
    for entry in fs::read_dir(directory).unwrap() {
        let source = entry.unwrap().path();
        if source.is_dir() {
            collect(root, &source, statements);
        } else if source
            .extension()
            .is_some_and(|extension| extension == "rs")
        {
            let file = syn::parse_file(&fs::read_to_string(&source).unwrap()).unwrap();
            Collector {
                source: &source,
                root,
                statements,
            }
            .visit_file(&file);
        }
    }
}

fn statements() -> Statements {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut statements = Statements::default();
    collect(root, &root.join("src"), &mut statements);
    assert!(!statements.queries.is_empty() && !statements.schema.is_empty());
    statements
}

fn catalog_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/postgres_query_catalog.json")
}

fn read_catalog() -> QueryCatalog {
    serde_json::from_slice(&fs::read(catalog_path()).unwrap()).unwrap()
}

#[test]
fn query_catalog_matches_source_without_database() {
    let actual = statements();
    let catalog = read_catalog();
    let regenerate = "使用 bash server/tests/run_local.sh --prepare-sql 重新验证";
    assert_eq!(
        actual.schema, catalog.schema,
        "数据库结构已变更，{regenerate}"
    );
    for (digest, (source, sql)) in &actual.queries {
        assert!(
            catalog.queries.contains_key(digest),
            "{source} 有未验证的 SQL，{regenerate}\n{sql}"
        );
    }
    assert_eq!(
        actual.queries.len(),
        catalog.queries.len(),
        "查询已删除，{regenerate}"
    );
}

#[tokio::test]
#[ignore = "需要独占的本地 PostgreSQL 测试数据库"]
async fn postgres_describes_every_runtime_query() {
    let database =
        std::env::var("T2_GAME_TEST_DATABASE_URL").expect("请使用本地 PostgreSQL 检查入口");
    let pool = PgPoolOptions::new().connect(&database).await.unwrap();
    assert_eq!(
        t2_server::postgres::query_scalar::<_, String>("SELECT current_database()")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "t2_online_queue_test"
    );
    store::initialize(&pool).await.unwrap();
    let actual = statements();
    let mut catalog = QueryCatalog {
        schema: actual.schema,
        queries: BTreeMap::new(),
    };
    for (digest, (source, sql)) in actual.queries {
        let description = pool
            .describe(&sql)
            .await
            .unwrap_or_else(|error| panic!("{source}: {error}\n{sql}"));
        let Some(Either::Left(types)) = description.parameters() else {
            panic!("缺少 PostgreSQL 参数类型：{source}\n{sql}");
        };
        catalog.queries.insert(
            digest,
            QueryDescription {
                parameters: types.iter().map(|kind| kind.name().into()).collect(),
                columns: description
                    .columns()
                    .iter()
                    .map(|column| (column.name().into(), column.type_info().name().into()))
                    .collect(),
            },
        );
    }
    let error = pool
        .describe("SELECT t2_nonexistent_column FROM game_job")
        .await
        .unwrap_err();
    assert_eq!(
        error
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref(),
        Some("42703")
    );
    if std::env::var_os("T2_PREPARE_SQL_CATALOG").is_some() {
        let mut json = serde_json::to_string_pretty(&catalog).unwrap();
        json.push('\n');
        fs::write(catalog_path(), json).unwrap();
    } else {
        assert_eq!(
            catalog,
            read_catalog(),
            "SQL 参数或返回列与已准备结果不一致"
        );
    }
    println!(
        "已检查 {} 条运行期查询的参数、返回列和不存在的列",
        catalog.queries.len()
    );
}
