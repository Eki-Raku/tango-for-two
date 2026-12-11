use rusqlite::{params, Transaction};

use crate::DomainResult;

/// Invalidate outstanding role work in the same transaction as an archive.
pub fn advance(tx: &Transaction<'_>, owner: &str, role: i64) -> DomainResult<()> {
    tx.execute(
        "INSERT INTO local_role_task_epoch(owner_user_id,role_id,revision) VALUES (?1,?2,1)
         ON CONFLICT(owner_user_id,role_id) DO UPDATE SET revision=revision+1",
        params![owner, role],
    )?;
    Ok(())
}
