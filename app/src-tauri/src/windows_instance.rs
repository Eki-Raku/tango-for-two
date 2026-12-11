use std::{
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr,
    sync::Arc,
    thread,
};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0},
    System::Threading::{CreateEventW, SetEvent, WaitForMultipleObjects, INFINITE},
};

pub(crate) struct Instance(OwnedHandle);
pub(crate) struct ActivationListener(Arc<OwnedHandle>);

fn event(name: Option<&[u16]>) -> io::Result<(OwnedHandle, bool)> {
    let handle = unsafe {
        CreateEventW(ptr::null(), 0, 0, name.map_or(ptr::null(), |s| s.as_ptr()))
    };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let existing = name.is_some() && unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    Ok((unsafe { OwnedHandle::from_raw_handle(handle) }, existing))
}

// Local scopes the event to this Windows logon session. The Tauri identifier
// gives installed and Dev builds separate workers and activation targets.
pub(crate) fn acquire(identifier: &str) -> io::Result<Option<Instance>> {
    let name: Vec<_> = format!("Local\\{identifier}.activate\0").encode_utf16().collect();
    let (handle, existing) = event(Some(&name))?;
    if existing {
        if unsafe { SetEvent(handle.as_raw_handle()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        return Ok(None);
    }
    Ok(Some(Instance(handle)))
}

impl Instance {
    pub(crate) fn listen(self, app: AppHandle) -> io::Result<()> {
        let stop = Arc::new(event(None)?.0);
        let listener = ActivationListener(stop.clone());
        let owner = app.clone();
        thread::Builder::new().name("t2-window-activate".into()).spawn(move || {
            let handles = [stop.as_raw_handle(), self.0.as_raw_handle()];
            while unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) }
                == WAIT_OBJECT_0 + 1
            {
                crate::show_main(&owner);
            }
        })?;
        app.manage(listener);
        Ok(())
    }
}

impl ActivationListener {
    pub(crate) fn stop(&self) {
        unsafe { SetEvent(self.0.as_raw_handle()); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Threading::WaitForSingleObject;

    #[test]
    fn relaunch_signals_only_its_own_session_instance() {
        let id = format!("t2.instance.test.{}", std::process::id());
        let first = acquire(&id).unwrap().unwrap();
        let other = acquire(&format!("{id}.dev")).unwrap().unwrap();
        assert!(acquire(&id).unwrap().is_none());
        assert_eq!(unsafe { WaitForSingleObject(first.0.as_raw_handle(), 0) }, WAIT_OBJECT_0);
        assert_ne!(unsafe { WaitForSingleObject(other.0.as_raw_handle(), 0) }, WAIT_OBJECT_0);
        drop(first);
        assert!(acquire(&id).unwrap().is_some());
    }
}
