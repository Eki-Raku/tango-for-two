//! Limits for rich player messages. The transport still checks that each asset
//! belongs to the account and role before acknowledging the message.

pub const PART_TEXT_LIMIT: usize = 4_000;

pub fn valid_gallery_size(count: usize) -> bool {
    (1..=9).contains(&count)
}

pub fn valid_gallery<T: PartialEq>(items: &[T]) -> bool {
    valid_gallery_size(items.len())
        && items
            .iter()
            .enumerate()
            .all(|(index, item)| !items[..index].contains(item))
}
