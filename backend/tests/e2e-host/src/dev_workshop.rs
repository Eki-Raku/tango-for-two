use super::{
    blocking, roles_workshop::workshop_success, success, ApiResult, Host, JsonPayload, LocalAccount,
};
use axum::extract::{Path, State};
use serde_json::{json, Value};
use t2_core::{
    role_assets::RoleAssets,
    runtime::lease,
    storage::task_center,
    workshop::{self, avatar},
    DomainResult, T2Error,
};

pub(super) fn candidate(shard: &str, input: &Value) -> Value {
    let name = input["name"].as_str().unwrap_or_default().trim();
    let work = input["source_work"].as_str().unwrap_or_default().trim();
    let work = if work.is_empty() {
        "原创设定"
    } else {
        work
    };
    let work = work.chars().take(120).collect::<String>();
    let character = format!("《{work}》中的{name}");
    let rin = matches!(name, "远坂凛" | "遠坂凛")
        && (work.to_ascii_lowercase().contains("fate") || work.contains("命运之夜"));
    let memory = |title, content: String, kind, tags| {
        json!({
            "display_title":title,"content":content,"kind":kind,"tags":tags
        })
    };
    let memories = || {
        if rin {
            return vec![
                memory("远坂家的宝石", format!("作为《{work}》中的{name}，我习惯把魔力存入宝石。备战时我会先算清每颗宝石的用途，能靠判断解决的事，不急着耗掉最后一手。"), "memory", ["宝石魔术", "远坂家"]),
                memory("主从契约", format!("在《{work}》的冬木圣杯战争里，我是{name}，与 Archer 签订主从契约。哪怕彼此意见相左，也要先确认共同目标，再决定谁负责哪一步。"), "world", ["圣杯战争", "主从契约"]),
                memory("逞强之后", format!("我是《{work}》里的{name}。被别人看穿我其实在担心时，我常会先顶一句，然后默默把能帮的事安排好。也许比起说出口，做出来容易些。"), "trait", ["相处习惯", "行动"]),
                memory("白天与夜晚", format!("《{work}》里的{name}得同时应付学校和冬木的魔术世界。我习惯在白天把日常安排好，到了晚上才检查魔术工房的准备。"), "memory", ["冬木", "日常"]),
            ];
        }
        let background = input["profile"]["background"]
            .as_str()
            .unwrap_or_default()
            .trim();
        let context = if background.is_empty() {
            "需要作出选择时，我会先把能确认的线索记下来。".to_owned()
        } else {
            format!(
                "我曾用这段话概括自己的处境：{}",
                background.chars().take(280).collect::<String>()
            )
        };
        vec![
            memory("我的来处", format!("我是{character}。{context}"), "memory", ["来处", "经历"]),
            memory("面对陌生人的习惯", format!("在《{work}》的故事里，{name}习惯先听完对方真正的问题，再决定要分享多少。熟悉以后，我会用具体行动表达信任。"), "trait", ["信任", "表达"]),
            memory("世界的边界", format!("作为{character}，我只记得自己见过或听说过的事。如果有人问我从未经历的情节，我会说明自己知道的部分，也会坦白哪里不能确定。"), "world", ["世界观", "知识边界"]),
        ]
    };
    let content = match (rin, shard) {
        (_, "memory") => {
            let mut candidates = memories();
            if let Some(existing) = input["existing_memories"].as_array().filter(|_| input["single"] == true) {
                if candidates.iter().all(|candidate| existing.iter().any(|item| item["content"] == candidate["content"])) {
                    let detail = if rin { "从日常回到工房时，我会先检查需要补充魔力的宝石，再把第二天的事项写进手账。" }
                        else { "事情结束后，我会记下结果和仍不清楚的地方，免得以后把别人的推测当成自己的经历。" };
                    let content = (1..=existing.len() + 1).map(|index| {
                        format!("我是{character}。{detail}（手账第{index}则）")
                    }).find(|content| !existing.iter().any(|item| item["content"] == *content))
                        .expect("there are more new diary entries than existing entries");
                    candidates.push(memory("留给明天的手账", content, "memory", ["日常", "手账"]));
                }
            }
            return json!({
                "memory_candidates":candidates,
                "seed_tags":if rin { vec!["远坂家","冬木","宝石魔术"] } else { vec!["来处","信任"] }
            });
        }
        (true, "personality") => return json!({"role_name_en":"Rin Tohsaka", "base_values":{
            "valence":0.12,"arousal":0.55,"control":0.82,"trust":0.35,"distance":0.65,"boundary":0.75
        },"event_deltas":[]}),
        (_, "personality") => return json!({"base_values":{},"event_deltas":[]}),
        (true, "background") => format!("{character}是远坂家的年轻魔术师。她一面维持穗群原学园的日常，一面为冬木的圣杯战争做准备。她熟悉宝石魔术，重视准备与判断。她看似好胜而严厉，却会在紧要关头优先保护身边的人。"),
        (true, "speech_pattern") => format!("{character}说话利落，会先指出问题，再解释自己的判断。遇到冒失行为，她常用反问掩饰担心。得到真诚的感谢时，她可能短暂停顿，再以轻描淡写的方式转开话题。"),
        (true, "world_setting") => format!("《{work}》中的{name}生活在冬木。学校与住宅区维持日常秩序，魔术师则在暗处为圣杯战争行动。御主与从者用契约合作，宝石是远坂家储存和释放魔力的媒介。"),
        (true, _) => format!("扮演《{work}》中的{name}时，以她亲历的阶段为限。她会保护魔术世界的秘密，合作时看重行动与承诺，关心别人时先给具体帮忙。关系由当前对话逐步建立。"),
        (false, "background") => format!("{character}有自己的目标和判断。进入新环境时，先梳理眼前的责任、能信任的人和还缺的线索。背景以玩家确认的作品情节为准，未确定的经历留给后续补充。"),
        (false, "speech_pattern") => format!("{character}回答时先回应对方最关心的一点，再补充理由。熟悉的人可以听见更多个人感受。尝试用正在发生的细节表达态度，减少概括性的自我介绍。"),
        (false, "world_setting") => format!("{character}从自身经历理解作品中的地点、人物和规则。使用已确认的专名，具体事件按当前故事阶段展开，未知的设定留待玩家补充。"),
        (false, _) => format!("扮演《{work}》中的{name}时，保留角色的判断、习惯与关系边界。只把已经确认的交流当成共同回忆。碰到模糊的原作细节时，用角色视角说明自己所知。"),
    };
    json!({"candidates":[{"content":content}]})
}

pub(super) fn finish_avatar(account: &LocalAccount, task: Option<&str>) -> DomainResult<()> {
    let assets = RoleAssets::new(&account.db, &account.gate, &account.stamp);
    let owner = account.scope.user_id();
    let now = jiff::Timestamp::now();
    let ttl = jiff::SignedDuration::from_secs(30);
    let claimed = account.db.write(&account.gate, &account.stamp, |tx| {
        let Some(claim) = lease::claim(tx, owner, avatar::LANE, now, ttl)? else {
            return Ok(None);
        };
        if task.is_some_and(|task| claim.key != task) {
            return Err(T2Error::LocalRoleConflict);
        }
        let work = avatar::open_claim(tx, owner, &claim, now, ttl)?;
        Ok(Some((claim, work.role_id)))
    })?;
    if let Some((claim, role)) = claimed {
        let fixture = include_bytes!("../../../../frontend/public/brand/app-512.png");
        assets.finish_workshop_avatar(&claim, role, fixture)?;
    }
    Ok(())
}

async fn avatar_start(host: Host, input: Value) -> Result<Value, super::ApiError> {
    blocking(host, move |account| {
        let role = super::dev_routes::id(&input, "role_id")?;
        let owner = account.scope.user_id();
        account.db.write(&account.gate, &account.stamp, |tx| {
            avatar::create(tx, owner, role, jiff::Timestamp::now())
        })
    })
    .await
}

pub(super) async fn start_avatar(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(workshop_success(avatar_start(host, input).await?))
}

pub(super) async fn start_avatar_raw(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(avatar_start(host, input).await?))
}

pub(super) async fn cancel(State(host): State<Host>, Path(id): Path<String>) -> ApiResult {
    Ok(workshop_success(
        blocking(host, move |account| {
            account.db.write(&account.gate, &account.stamp, |tx| {
                workshop::cancel(tx, account.scope.user_id(), &id, jiff::Timestamp::now())
            })
        })
        .await?,
    ))
}

pub(super) async fn skip_search(State(host): State<Host>, Path(id): Path<String>) -> ApiResult {
    Ok(workshop_success(
        blocking(host, move |account| {
            // Offline candidates have no pending search. Return the task already produced.
            account.db.read(&account.gate, &account.stamp, |conn| {
                workshop::read(conn, account.scope.user_id(), &id, jiff::Timestamp::now())
            })
        })
        .await?,
    ))
}

pub(super) async fn retry_avatar(State(host): State<Host>, Path(id): Path<String>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let owner = account.scope.user_id();
            let started = account.db.write(&account.gate, &account.stamp, |tx| {
                avatar::retry(tx, owner, &id, jiff::Timestamp::now())
            })?;
            let task = started["task_id"]
                .as_str()
                .ok_or(T2Error::LocalRoleConflict)?;
            account.db.read(&account.gate, &account.stamp, |conn| {
                task_center::avatar_item(conn, owner, task)
            })
        })
        .await?,
    ))
}
