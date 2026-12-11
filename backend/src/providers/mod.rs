pub mod gateway;
pub mod official_services;
mod network;
pub mod search;

pub fn api_key_is_valid(value: &str) -> bool {
    !value.is_empty() && value.len() <= 8192 && value.bytes().all(|byte| byte.is_ascii_graphic())
}
