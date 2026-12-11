//! 有界增量解析SSE帧，不把断线时尚未完整提交的内容当成消息。
use crate::native_session::SessionError;
use std::time::Duration;

const MAX_FRAME_BYTES: usize = 1024 * 1024;
const STABLE_STREAM: Duration = Duration::from_secs(45);

pub(crate) fn stream_status(status: u16) -> Result<(), SessionError> {
    match status {
        200..=299 => Ok(()),
        403 => Err(SessionError::Forbidden),
        _ => Err(SessionError::Transient),
    }
}

/// 在重连间隔的一半到上限之间抖动。连续稳定收流后才从最短间隔开始。
pub(crate) fn stream_backoff(previous_ceiling: u64, connected_for: Duration) -> (u64, u64) {
    let ceiling = if connected_for >= STABLE_STREAM {
        1_000
    } else {
        previous_ceiling
    };
    (ceiling, (ceiling * 2).min(30_000))
}

pub struct NativeEvent {
    pub event: String,
    pub id: Option<String>,
    pub data: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ParseError {
    FrameTooLarge,
    InvalidUtf8,
}

#[derive(Default)]
pub struct SseParser {
    line: Vec<u8>,
    data: Vec<String>,
    event: String,
    id: Option<String>,
    frame_bytes: usize,
    started: bool,
}

impl SseParser {
    /// 按字节接收网络分块，完整行才解码，避免截断中文或多字节字符。
    pub fn feed(&mut self, chunk: &[u8]) -> Result<Vec<NativeEvent>, ParseError> {
        let mut events = Vec::new();
        for &byte in chunk {
            self.frame_bytes += 1;
            if self.frame_bytes > MAX_FRAME_BYTES {
                return Err(ParseError::FrameTooLarge);
            }
            if byte == b'\n' {
                if let Some(event) = self.finish_line()? {
                    events.push(event);
                }
            } else {
                self.line.push(byte);
            }
        }
        Ok(events)
    }

    /// 空行提交当前事件；心跳注释不生成应用事件，也不保留正文副本。
    fn finish_line(&mut self) -> Result<Option<NativeEvent>, ParseError> {
        let bytes = std::mem::take(&mut self.line);
        let line = std::str::from_utf8(&bytes).map_err(|_| ParseError::InvalidUtf8)?;
        let mut line = line.strip_suffix('\r').unwrap_or(line);
        if !self.started {
            line = line.strip_prefix('\u{feff}').unwrap_or(line);
            self.started = true;
        }
        if line.is_empty() {
            self.frame_bytes = 0;
            let event = if self.data.is_empty() {
                None
            } else {
                Some(NativeEvent {
                    event: if self.event.is_empty() {
                        "message".into()
                    } else {
                        self.event.clone()
                    },
                    id: self.id.clone(),
                    data: self.data.join("\n"),
                })
            };
            self.data.clear();
            self.event.clear();
            return Ok(event);
        }
        if line.starts_with(':') {
            return Ok(None);
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "data" => self.data.push(value.to_string()),
            "event" => self.event = value.to_string(),
            "id" if !value.contains('\0') => self.id = Some(value.to_string()),
            _ => {}
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_streams_keep_backing_off_and_transient_http_does_not_close_subscription() {
        assert_eq!(
            stream_backoff(8_000, Duration::from_secs(1)),
            (8_000, 16_000)
        );
        assert_eq!(stream_backoff(30_000, Duration::ZERO), (30_000, 30_000));
        assert_eq!(stream_backoff(30_000, STABLE_STREAM), (1_000, 2_000));
        assert!(matches!(stream_status(403), Err(SessionError::Forbidden)));
        for status in [404, 408, 429, 502, 503] {
            assert!(matches!(
                stream_status(status),
                Err(SessionError::Transient)
            ));
        }
        assert!(stream_status(200).is_ok());
    }

    #[test]
    fn chinese_message_survives_every_byte_boundary() {
        let mut parser = SseParser::default();
        let mut events = Vec::new();
        let frame = "id: event-1\nevent: humanized_reply_part\ndata: {\"content\":\"你好\"}\n\n";
        for byte in frame.as_bytes() {
            events.extend(parser.feed(&[*byte]).unwrap());
        }
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].id.as_deref(), Some("event-1"));
        assert_eq!(events[0].event, "humanized_reply_part");
        assert_eq!(events[0].data, "{\"content\":\"你好\"}");
    }

    #[test]
    fn comments_bom_crlf_and_multiline_data_keep_protocol_meaning() {
        let mut parser = SseParser::default();
        let events = parser.feed("\u{feff}:connected\r\n\r\n:keepalive 1\r\n\r\nid: first\r\nevent: custom\r\ndata: line1\r\ndata: line2\r\n\r\n".as_bytes()).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data, "line1\nline2");
        assert_eq!(events[0].event, "custom");
        assert_eq!(events[0].id.as_deref(), Some("first"));
    }

    #[test]
    fn incomplete_frame_never_dispatches_and_oversize_fails_closed() {
        let mut parser = SseParser::default();
        assert!(parser.feed(b"data: incomplete\n").unwrap().is_empty());
        assert!(matches!(
            parser.feed(&vec![b'x'; MAX_FRAME_BYTES]),
            Err(ParseError::FrameTooLarge)
        ));
    }
}
