use jiff::civil::Date;
use jiff::civil::DateTime;
use jiff::civil::Time;

pub const DEFAULT_DRAFT_TIME: Time = Time::constant(21, 0, 0, 0);

pub fn preparation_targets(local: DateTime, draft_at: Time) -> (Vec<Date>, Vec<Date>) {
    let today = local.date();
    let mut months = vec![today.first_of_month()];
    let mut days = vec![today];
    if let Some(tomorrow) = today.tomorrow().ok() {
        if tomorrow.day() == 1 {
            months.push(tomorrow);
        }
        if local.time() >= draft_at {
            days.push(tomorrow);
        }
    }
    (months, days)
}
