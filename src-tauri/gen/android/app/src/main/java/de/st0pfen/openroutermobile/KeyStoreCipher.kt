package de.st0pfen.openroutermobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * AES-256-GCM encryption backed by a non-exportable key in AndroidKeyStore.
 * Called from Rust (keystore.rs) through JNI as static methods.
 */
object KeyStoreCipher {
  private const val PROVIDER = "AndroidKeyStore"
  private const val ALIAS = "orbit_key_store_key"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val IV_BYTES = 12
  private const val TAG_BITS = 128

  private fun key(): SecretKey {
    val store = KeyStore.getInstance(PROVIDER).apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
    generator.init(
      KeyGenParameterSpec.Builder(
        ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey()
  }

  /** Returns Base64(iv || ciphertext || tag). */
  @JvmStatic
  fun encrypt(plaintext: String): String {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val iv = cipher.iv
    val sealed = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
    return Base64.encodeToString(iv + sealed, Base64.NO_WRAP)
  }

  @JvmStatic
  fun decrypt(payload: String): String {
    val raw = Base64.decode(payload, Base64.NO_WRAP)
    require(raw.size > IV_BYTES) { "ciphertext too short" }
    val iv = raw.copyOfRange(0, IV_BYTES)
    val sealed = raw.copyOfRange(IV_BYTES, raw.size)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, iv))
    return String(cipher.doFinal(sealed), Charsets.UTF_8)
  }
}
