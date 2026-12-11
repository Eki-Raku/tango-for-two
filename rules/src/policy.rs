use jiff::civil::Time;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Availability {
    Free,
    Delayed,
    Blocked,
    Unknown,
}

#[derive(Clone, Copy)]
pub struct QuietHours {
    pub start: Time,
    pub end: Time,
}

impl QuietHours {
    pub fn contains(self, time: Time) -> bool {
        let minutes = |clock: Time| i16::from(clock.hour()) * 60 + i16::from(clock.minute());
        let time = minutes(time);
        let start = minutes(self.start);
        let end = minutes(self.end);
        if start < end {
            (start..end).contains(&time)
        } else {
            start != end && (time >= start || time < end)
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ContactBlock {
    Archived,
    Disabled,
    QuietHours,
    FeedbackReduceToday,
    ScheduleNotFree,
    ReplyInProgress,
    ContactInProgress,
    RoleDailyLimit,
}

pub struct ContactContext {
    pub archived: bool,
    pub enabled: bool,
    pub quiet_hours: Option<QuietHours>,
    pub account_local_time: Time,
    pub feedback_reduce_today: bool,
    pub availability: Availability,
    pub reply_in_progress: bool,
    pub contact_in_progress: bool,
    pub sent_by_role: u32,
    pub role_daily_limit: Option<u32>,
}

/// Evaluate the current facts. Sending or receiving recently is not by itself a block.
pub fn contact_block(context: &ContactContext) -> Option<ContactBlock> {
    use ContactBlock::*;
    [
        (context.archived, Archived),
        (!context.enabled, Disabled),
        (
            context
                .quiet_hours
                .is_some_and(|hours| hours.contains(context.account_local_time)),
            QuietHours,
        ),
        (context.feedback_reduce_today, FeedbackReduceToday),
        (
            context.availability == Availability::Blocked,
            ScheduleNotFree,
        ),
        (context.reply_in_progress, ReplyInProgress),
        (context.contact_in_progress, ContactInProgress),
        (
            context
                .role_daily_limit
                .is_some_and(|limit| context.sent_by_role >= limit),
            RoleDailyLimit,
        ),
    ]
    .into_iter()
    .find_map(|(blocked, reason)| blocked.then_some(reason))
}

pub fn contact_daily_limit(frequency: &str) -> Option<u32> {
    match frequency {
        "low" => Some(1),
        "balanced" => Some(2),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActivityLane {
    DailyLife,
    InterestProject,
}

/// When interest is enabled again, prefer resuming the existing project.
/// The caller leaves the ordinary activity and its progress in storage.
pub fn next_activity_lane(interest_enabled: bool, existing_interest: bool) -> ActivityLane {
    if interest_enabled && existing_interest {
        ActivityLane::InterestProject
    } else {
        ActivityLane::DailyLife
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_hours_wrap_at_midnight_and_exclude_the_end() {
        let at = |hour| Time::constant(hour, 0, 0, 0);
        let quiet = QuietHours {
            start: at(23),
            end: at(7),
        };
        assert!(quiet.contains(at(23)));
        assert!(quiet.contains(at(0)));
        assert!(!quiet.contains(at(7)));
        assert!(!quiet.contains(at(22)));
    }

    #[test]
    fn active_contact_is_decided_from_current_facts() {
        let mut context = ContactContext {
            archived: false,
            enabled: true,
            quiet_hours: None,
            account_local_time: Time::MIN,
            feedback_reduce_today: false,
            availability: Availability::Delayed,
            reply_in_progress: false,
            contact_in_progress: false,
            sent_by_role: 1,
            role_daily_limit: contact_daily_limit("balanced"),
        };
        assert_eq!(contact_block(&context), None);
        context.contact_in_progress = true;
        assert_eq!(
            contact_block(&context),
            Some(ContactBlock::ContactInProgress)
        );
        context.archived = true;
        assert_eq!(contact_block(&context), Some(ContactBlock::Archived));
    }

    #[test]
    fn contact_frequency_is_per_role_and_natural_has_no_numeric_cap() {
        assert_eq!(contact_daily_limit("low"), Some(1));
        assert_eq!(contact_daily_limit("balanced"), Some(2));
        assert_eq!(contact_daily_limit("standard"), None);
    }

    #[test]
    fn paused_interest_does_not_block_daily_life() {
        assert_eq!(next_activity_lane(false, true), ActivityLane::DailyLife);
        assert_eq!(
            next_activity_lane(true, true),
            ActivityLane::InterestProject
        );
    }
}
