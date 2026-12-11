import { applicationIdentifier } from "./application-identity.mjs";

/** 生成原生系统密钥加密存储，凭据不进入Intent或明文偏好。 */
export function renderNativeCredentialStoreSource() {
  return `package ${applicationIdentifier}

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.AtomicFile
import androidx.annotation.Keep
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Keep
object NativeCredentialStore {
  private const val ALIAS = "t2.native.session.v1"
  private val AAD = "t2-native-session-v1".toByteArray(Charsets.UTF_8)
  private const val ONLINE_ALIAS = "t2.online.push.v1"
  private val ONLINE_AAD = "t2-online-push-v1".toByteArray(Charsets.UTF_8)

  private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, "t2-native-session.enc"))
  private fun onlineFile(context: Context) = AtomicFile(File(context.noBackupFilesDir, "t2-online-push.enc"))

  private fun existingKey(alias: String): SecretKey? {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    return store.getKey(alias, null) as? SecretKey
  }

  private fun key(alias: String = ALIAS): SecretKey {
    existingKey(alias)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
      init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256).build())
    }.generateKey()
  }

  private fun exists(file: File): Boolean {
    return try {
      Os.stat(file.path)
      true
    } catch (error: ErrnoException) {
      if (error.errno != OsConstants.ENOENT) throw error
      false
    }
  }

  // JNI maps failures to temporary unavailability. Null means no stored session.
  @JvmStatic @Synchronized
  fun read(context: Context): String? {
    val target = file(context)
    val bytes = try {
      target.readFully()
    } catch (error: FileNotFoundException) {
      if (!exists(target.baseFile) && !exists(File(target.baseFile.path + ".bak"))) return null
      throw error
    }
    check(bytes.size in 31..70000 && bytes[0].toInt() == 1 && bytes[1].toInt() == 12)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, checkNotNull(existingKey(ALIAS)), GCMParameterSpec(128, bytes.copyOfRange(2, 14)))
    cipher.updateAAD(AAD)
    val plaintext = cipher.doFinal(bytes.copyOfRange(14, bytes.size))
    return try { String(plaintext, Charsets.UTF_8) } finally { plaintext.fill(0) }
  }

  @JvmStatic @Synchronized
  fun write(context: Context, plaintext: String): Boolean = writeEncrypted(file(context), ALIAS, AAD, plaintext)

  @JvmStatic @Synchronized
  fun clear(context: Context): Boolean = deleteEncrypted(file(context))

  @Synchronized
  fun readOnlinePush(context: Context): String? = readEncrypted(onlineFile(context), ONLINE_ALIAS, ONLINE_AAD)

  @Synchronized
  fun writeOnlinePush(context: Context, plaintext: String): Boolean =
    writeEncrypted(onlineFile(context), ONLINE_ALIAS, ONLINE_AAD, plaintext)

  @Synchronized
  fun clearOnlinePush(context: Context): Boolean = deleteEncrypted(onlineFile(context))

  private fun readEncrypted(target: AtomicFile, alias: String, aad: ByteArray): String? {
    return try {
      val bytes = target.readFully()
      if (bytes.size !in 30..70000 || bytes[0].toInt() != 1) return null
      val ivSize = bytes[1].toInt() and 255
      if (ivSize != 12 || bytes.size <= 2 + ivSize + 16) return null
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key(alias), GCMParameterSpec(128, bytes.copyOfRange(2, 2 + ivSize)))
      cipher.updateAAD(aad)
      String(cipher.doFinal(bytes.copyOfRange(2 + ivSize, bytes.size)), Charsets.UTF_8)
    } catch (_: Exception) { null }
  }

  private fun writeEncrypted(target: AtomicFile, alias: String, aad: ByteArray, plaintext: String): Boolean {
    if (plaintext.length !in 1..65000) return false
    var stream: java.io.FileOutputStream? = null
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key(alias))
      cipher.updateAAD(aad)
      val encrypted = byteArrayOf(1, cipher.iv.size.toByte()) + cipher.iv + cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
      stream = target.startWrite()
      stream.write(encrypted)
      target.finishWrite(stream)
      true
    } catch (_: Exception) {
      stream?.let { target.failWrite(it) }
      false
    }
  }

  private fun deleteEncrypted(target: AtomicFile): Boolean {
    target.delete()
    return !target.baseFile.exists() && !File(target.baseFile.path + ".bak").exists() && !File(target.baseFile.path + ".new").exists()
  }

  private const val PERSONAL_ALIAS = "t2.personal.credentials.v1"
  private val entryPattern = Regex("[0-9a-f]{64}-(model-[1-9][0-9]*|search-(baidu|brave))-[0-9a-f]{32}")

  private fun personalFile(context: Context, entry: String): AtomicFile {
    require(entryPattern.matches(entry))
    val directory = File(context.noBackupFilesDir, "t2-personal-credentials")
    check(directory.isDirectory || directory.mkdir())
    return AtomicFile(File(directory, entry + ".enc"))
  }

  private fun decryptPersonal(context: Context, entry: String): ByteArray? {
    val target = personalFile(context, entry)
    if (!target.baseFile.exists() && !File(target.baseFile.path + ".bak").exists()) return null
    val bytes = target.readFully()
    check(bytes.size in 31..16415 && bytes[0].toInt() == 1 && bytes[1].toInt() == 12)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(PERSONAL_ALIAS), GCMParameterSpec(128, bytes.copyOfRange(2, 14)))
    cipher.updateAAD(entry.toByteArray(Charsets.UTF_8))
    return cipher.doFinal(bytes.copyOfRange(14, bytes.size))
  }

  @JvmStatic @Synchronized
  fun hasPersonal(context: Context, entry: String): Int {
    return try {
      val payload = decryptPersonal(context, entry) ?: return 0
      val exists = payload.isNotEmpty()
      payload.fill(0)
      if (exists) 1 else -1
    } catch (_: Exception) { -1 }
  }

  // JNI only. Corruption throws so Rust distinguishes it from a missing item.
  @JvmStatic @Synchronized
  fun readPersonal(context: Context, entry: String): String? {
    val payload = decryptPersonal(context, entry) ?: return null
    return try { String(payload, Charsets.UTF_8) } finally { payload.fill(0) }
  }

  @JvmStatic @Synchronized
  fun writePersonal(context: Context, entry: String, plaintext: String): Boolean {
    val payload = plaintext.toByteArray(Charsets.UTF_8)
    if (payload.size !in 1..16384) return false
    var target: AtomicFile? = null
    var stream: java.io.FileOutputStream? = null
    return try {
      val file = personalFile(context, entry)
      target = file
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key(PERSONAL_ALIAS))
      cipher.updateAAD(entry.toByteArray(Charsets.UTF_8))
      val encrypted = byteArrayOf(1, cipher.iv.size.toByte()) + cipher.iv + cipher.doFinal(payload)
      stream = file.startWrite()
      stream.write(encrypted)
      file.finishWrite(stream)
      true
    } catch (_: Exception) {
      stream?.let { target?.failWrite(it) }
      false
    } finally {
      payload.fill(0)
    }
  }

  @JvmStatic @Synchronized
  fun deletePersonal(context: Context, entry: String): Boolean {
    return try {
      val target = personalFile(context, entry)
      target.delete()
      !target.baseFile.exists() && !File(target.baseFile.path + ".bak").exists() && !File(target.baseFile.path + ".new").exists()
    } catch (_: Exception) { false }
  }
}
`;
}
