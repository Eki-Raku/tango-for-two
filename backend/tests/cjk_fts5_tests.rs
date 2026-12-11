use rusqlite::Connection;
use t2_core::storage::fts5::{cjk_unigram_tokenize, is_cjk_char, register_cjk_unigram_function};

#[test]
fn test_python_0038_cjk_unigram_parity() {
    // 1. Pure Chinese text
    let input = "我在上海";
    assert_eq!(cjk_unigram_tokenize(input), " 我  在  上  海 ");

    // 2. CJK Extension A characters (\u{3400} = 㐀, \u{4DBF} = 䶿)
    let ext_a_input = "㐀测试䶿";
    assert_eq!(cjk_unigram_tokenize(ext_a_input), " 㐀  测  试  䶿 ");

    // 3. Characters right outside CJK boundaries must NOT be tokenized as CJK
    // \u{33FF} is CJK Compatibility, not Extension A
    assert!(!is_cjk_char('\u{33FF}'));
    // \u{3400} is start of Extension A
    assert!(is_cjk_char('\u{3400}'));
    // \u{4DBF} is end of Extension A
    assert!(is_cjk_char('\u{4DBF}'));
    // \u{4DC0} is Yijing Hexagram Symbols
    assert!(!is_cjk_char('\u{4DC0}'));
    // \u{4E00} is start of CJK Unified
    assert!(is_cjk_char('\u{4E00}'));
    // \u{9FFF} is end of CJK Unified
    assert!(is_cjk_char('\u{9FFF}'));
    // \u{A000} is Yi Syllables
    assert!(!is_cjk_char('\u{A000}'));

    // 4. English words and numbers
    let eng_num = "Tango 2 for Two 2026";
    assert_eq!(cjk_unigram_tokenize(eng_num), "Tango 2 for Two 2026");

    // 5. Mixed Chinese, English, numbers and punctuation
    let mixed = "Hello, 世界！T2-120 进度 100%.";
    let tokenized = cjk_unigram_tokenize(mixed);
    assert_eq!(tokenized, "Hello,  世  界 ！T2-120  进  度  100%.");

    // 6. Whitespace handling
    let spaces = "  两个  空格  ";
    assert_eq!(cjk_unigram_tokenize(spaces), "   两  个    空  格   ");
}

#[test]
fn test_sqlite_scalar_function_t2_cjk_unigram() {
    let conn = Connection::open_in_memory().unwrap();
    register_cjk_unigram_function(&conn).unwrap();

    let result: String = conn
        .query_row("SELECT t2_cjk_unigram('AI角色陪伴游戏');", [], |row| {
            row.get(0)
        })
        .unwrap();

    assert_eq!(result, "AI 角  色  陪  伴  游  戏 ");
}

#[test]
fn saved_memory_text_is_indexed_and_removed_by_the_schema_triggers() {
    let conn = Connection::open_in_memory().unwrap();
    register_cjk_unigram_function(&conn).unwrap();
    conn.execute_batch(include_str!("../src/storage/schema.sql"))
        .unwrap();
    conn.execute_batch(
        "INSERT INTO memory_record(id,user_id,role_id,lineage_id,memory_type,memory_key,memory_kind,
            perspective,validity_status,current_revision_no,content,importance,confidence,
            emotional_intensity,recurrence_count,access_count,is_archived,is_seed,created_at,updated_at)
         VALUES(1,'fixture',1,'line','long_term','test','fact','user','active',1,'上海游记',.6,.7,
            0,0,0,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);",
    )
    .unwrap();

    let indexed = |query| {
        conn.query_row(
            "SELECT count(*) FROM memory_record_fts WHERE memory_record_fts MATCH ?1",
            [query],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
    };
    assert_eq!(indexed(r#""上" "海""#), 1);
    conn.execute("UPDATE memory_record SET content='杭州游记' WHERE id=1", [])
        .unwrap();
    assert_eq!(indexed(r#""上" "海""#), 0);
    assert_eq!(indexed(r#""杭" "州""#), 1);
    conn.execute("DELETE FROM memory_record WHERE id=1", [])
        .unwrap();
    assert_eq!(indexed(r#""杭" "州""#), 0);
}
