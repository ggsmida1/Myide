use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("文件或设备操作失败：{0}")]
    Io(#[from] std::io::Error),
    #[error("路径不在笔记库内：{0}")]
    OutsideVault(String),
    #[error("mq: {0}")]
    Mq(String),
    #[error("找不到会话：{0}")]
    SessionNotFound(String),
    #[error("{0}")]
    Other(String),
}

/// Commands return the error message to the frontend as a plain string.
impl Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;
