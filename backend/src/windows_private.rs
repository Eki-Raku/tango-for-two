//! Private per-user account directories and regular files on Windows.
use std::{
    ffi::c_void,
    fs::{self, File, OpenOptions},
    io,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Component, Path, PathBuf},
    ptr,
    sync::OnceLock,
};
use windows_sys::Win32::{
    Foundation::{LocalFree, ERROR_ALREADY_EXISTS},
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            GetSecurityInfo, SE_FILE_OBJECT,
        },
        GetAce, GetSecurityDescriptorControl, GetSecurityDescriptorDacl, GetTokenInformation,
        TokenUser, ACE_HEADER, ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSID,
        SE_DACL_PROTECTED, TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::{
        CreateDirectoryW, GetFileInformationByHandle, MoveFileExW, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, MOVEFILE_WRITE_THROUGH, READ_CONTROL,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

struct LocalAllocation(*mut c_void);

impl Drop for LocalAllocation {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}

fn denied() -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, "unsafe private storage path")
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

fn sid_string(sid: PSID) -> io::Result<String> {
    let mut string = ptr::null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut string) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let _allocation = LocalAllocation(string.cast());
    // The API returns a NUL-terminated string containing an ASCII SID.
    let len = (0..).take_while(|&i| unsafe { *string.add(i) } != 0).count();
    Ok(String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(string, len) }))
}

fn user_sid() -> io::Result<&'static str> {
    static SID: OnceLock<String> = OnceLock::new();
    if let Some(sid) = SID.get() {
        return Ok(sid);
    }
    let mut raw = ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut needed = 0;
    unsafe { GetTokenInformation(token.as_raw_handle(), TokenUser, ptr::null_mut(), 0, &mut needed) };
    if needed == 0 {
        return Err(io::Error::last_os_error());
    }
    // An aligned buffer holds TOKEN_USER followed by the SID it points to.
    let mut storage = vec![0_usize; (needed as usize).div_ceil(std::mem::size_of::<usize>())];
    if unsafe {
        GetTokenInformation(token.as_raw_handle(), TokenUser, storage.as_mut_ptr().cast(), needed, &mut needed)
    } == 0 {
        return Err(io::Error::last_os_error());
    }
    let user = unsafe { &*storage.as_ptr().cast::<TOKEN_USER>() };
    let sid = sid_string(user.User.Sid)?;
    Ok(SID.get_or_init(|| sid))
}

fn private_descriptor(directory: bool) -> io::Result<LocalAllocation> {
    let user = user_sid()?;
    let (control, flags) = if directory { ("P", "OICI") } else { ("", "ID") };
    let sddl = format!("D:{control}(A;{flags};FA;;;SY)(A;{flags};FA;;;BA)(A;{flags};FA;;;{user})");
    let sddl: Vec<_> = sddl.encode_utf16().chain(Some(0)).collect();
    let mut descriptor = LocalAllocation(ptr::null_mut());
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(), 1, &mut descriptor.0, ptr::null_mut(),
        )
    } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(descriptor)
}

pub fn prepare_root(path: &Path) -> io::Result<PathBuf> {
    if !path.is_absolute() || path.parent().is_none()
        || path.components().any(|part| part == Component::ParentDir)
    {
        return Err(denied());
    }
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) if meta.is_dir()
                && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 => {}
            Ok(_) => return Err(denied()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    fs::create_dir_all(path)?;
    path.canonicalize()
}

pub fn private_directory(path: &Path) -> io::Result<()> {
    let descriptor = private_descriptor(true)?;
    let attrs = windows_sys::Win32::Security::SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<windows_sys::Win32::Security::SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0,
        bInheritHandle: 0,
    };
    if unsafe { CreateDirectoryW(wide(path).as_ptr(), &attrs) } == 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_ALREADY_EXISTS as i32) {
            return Err(error);
        }
    }
    check_private_directory(path)
}

pub fn check_private_directory(path: &Path) -> io::Result<()> {
    let file = OpenOptions::new()
        .access_mode(READ_CONTROL | FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(denied());
    }
    check_permissions(&file, true)
}

fn check_permissions(file: &File, directory: bool) -> io::Result<()> {
    let mut actual = LocalAllocation(ptr::null_mut());
    let mut owner = ptr::null_mut();
    let mut actual_acl = ptr::null_mut();
    let result = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            ptr::null_mut(),
            &mut actual_acl,
            ptr::null_mut(),
            &mut actual.0,
        )
    };
    if result != 0 {
        return Err(io::Error::from_raw_os_error(result as i32));
    }
    if owner.is_null() || actual_acl.is_null() {
        return Err(denied());
    }
    let owner = sid_string(owner)?;
    if owner != user_sid()? && !matches!(owner.as_str(), "S-1-5-18" | "S-1-5-32-544") {
        return Err(denied());
    }
    let (mut control, mut revision) = (0, 0);
    if unsafe { GetSecurityDescriptorControl(actual.0, &mut control, &mut revision) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if (control & SE_DACL_PROTECTED != 0) != directory {
        return Err(denied());
    }

    let expected = private_descriptor(directory)?;
    let (mut present, mut defaulted, mut expected_acl) = (0, 0, ptr::null_mut());
    if unsafe { GetSecurityDescriptorDacl(expected.0, &mut present, &mut expected_acl, &mut defaulted) } == 0
        || present == 0 || expected_acl.is_null()
    {
        return Err(denied());
    }
    // GetAce supplies entries in the descriptors owned above. Compare the ACEs
    // themselves so ACL allocation padding and the order of allow entries can vary.
    let entries = |acl: *mut ACL| -> io::Result<Vec<&[u8]>> {
        (0..u32::from(unsafe { (*acl).AceCount }))
            .map(|index| {
                let mut ace = ptr::null_mut();
                if unsafe { GetAce(acl, index, &mut ace) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                let len = usize::from(unsafe { (*ace.cast::<ACE_HEADER>()).AceSize });
                Ok(unsafe { std::slice::from_raw_parts(ace.cast(), len) })
            })
            .collect()
    };
    let expected = entries(expected_acl)?;
    let actual = entries(actual_acl)?;
    if expected.len() != actual.len() || !expected.iter().all(|ace| actual.contains(ace)) {
        return Err(denied());
    }
    Ok(())
}

pub fn check_file(path: &Path) -> io::Result<()> {
    open_file(path, OpenOptions::new().access_mode(READ_CONTROL | FILE_READ_ATTRIBUTES)).map(drop)
}

pub fn open_file(path: &Path, options: &mut OpenOptions) -> io::Result<File> {
    let file = options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path)?;
    let meta = file.metadata()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if !meta.is_file() || info.nNumberOfLinks != 1 || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(denied());
    }
    check_permissions(&file, false)?;
    Ok(file)
}

pub(crate) fn publish_new_file(staging: &Path, destination: &Path) -> io::Result<()> {
    if unsafe { MoveFileExW(wide(staging).as_ptr(), wide(destination).as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
