use jiff::{civil::Date, tz::TimeZone, Timestamp};
use rusqlite::types::Value;
use t2_rules::time::local_date_boundary;

/// Add date thresholds before pagination or LIMIT. The caller supplies a fixed SQL expression.
/// On a rollback across midnight, the threshold briefly becomes false again.
pub(crate) fn date_filter(
    zone: &TimeZone,
    start: Option<Date>,
    end: Option<Date>,
    expression: &str,
    args: &mut Vec<Value>,
) -> Option<String> {
    let mut condition = String::new();
    let mut bind = |time: Timestamp| {
        args.push(time.as_second().into());
        args.len()
    };
    for (date, inclusive_start) in [(start, true), (end, false)] {
        let Some(date) = date else { continue };
        let boundary = local_date_boundary(zone, date)?;
        let first = bind(boundary.first);
        let comparison = if inclusive_start { ">=" } else { "<" };
        match boundary.previous_date {
            Some(repeated) => {
                let rollback = bind(repeated.start);
                let restart = bind(repeated.end);
                if inclusive_start {
                    condition.push_str(&format!(
                        " AND {expression}>=?{first} AND ({expression}<?{rollback} OR {expression}>=?{restart})"
                    ));
                } else {
                    condition.push_str(&format!(
                        " AND ({expression}<?{first} OR ({expression}>=?{rollback} AND {expression}<?{restart}))"
                    ));
                }
            }
            None => condition.push_str(&format!(" AND {expression}{comparison}?{first}")),
        }
    }
    Some(condition)
}
