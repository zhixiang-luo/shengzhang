package com.shengzhang.screencapture

import android.content.ContextWrapper
import android.database.sqlite.SQLiteDatabase
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.SQLiteMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
class OverlayLedgerTest {
  @get:Rule val directory = TemporaryFolder()
  private lateinit var context: ContextWrapper
  private lateinit var settings: OverlaySettings
  private val bill = OverlaySaveInput("capture", "expense", 1200, "lunch", "2026-12-01T01:30:00+08:00", "测试")

  @Before fun prepare() {
    val files = directory.newFolder("files")
    context = object : ContextWrapper(RuntimeEnvironment.getApplication()) {
      override fun getFilesDir(): File = files
    }
    val file = File(File(files, "SQLite").apply { mkdirs() }, "shengzhang.db")
    settings = OverlaySettings("https://example.invalid", file.path, "local-only", false)
    SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
      db.execSQL("CREATE TABLE categories(id TEXT PRIMARY KEY,name TEXT,type TEXT,parent_id TEXT,is_archived INTEGER,sort_order INTEGER)")
      db.execSQL("INSERT INTO categories VALUES ('food','餐饮','expense',NULL,0,1), ('lunch','午餐','expense','food',0,2)")
      db.execSQL("""CREATE TABLE transactions(
        id TEXT PRIMARY KEY, type TEXT NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL,
        category_id TEXT NOT NULL REFERENCES categories(id), subcategory_id TEXT REFERENCES categories(id),
        occurred_at TEXT NOT NULL, note TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('screen','manual','voice')),
        voice_batch_id TEXT, voice_entry_index INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT)""")
      db.execSQL("CREATE TABLE backup_state(id INTEGER PRIMARY KEY, status TEXT NOT NULL)")
      db.execSQL("INSERT INTO backup_state VALUES (1, 'none')")
      db.version = 3
    }
  }

  private fun open() = SQLiteDatabase.openDatabase(settings.databasePath, null, SQLiteDatabase.OPEN_READWRITE)

  @Test fun nativeWriteIsAtomicAndSecondClickDoesNotOverwrite() {
    assertEquals(OverlaySaveResult.INSERTED, OverlayLedger.save(context, settings, bill))
    assertEquals(OverlaySaveResult.EXISTING, OverlayLedger.save(context, settings, bill))
    assertEquals(OverlaySaveResult.CONFLICT, OverlayLedger.save(context, settings, bill.copy(amountMinor = 9999)))
    open().use { db ->
      db.rawQuery("SELECT amount_minor,category_id,subcategory_id,occurred_at,source FROM transactions", null).use {
        assertEquals(1, it.count)
        it.moveToFirst()
        assertEquals(1200, it.getInt(0))
        assertEquals("food", it.getString(1))
        assertEquals("lunch", it.getString(2))
        assertEquals("2026-11-30T17:30:00.000Z", it.getString(3))
        assertEquals("screen", it.getString(4))
      }
      assertEquals("pending", db.compileStatement("SELECT status FROM backup_state WHERE id=1").use { it.simpleQueryForString() })
    }
  }

  @Test fun deletedAndOtherSourcesCannotBecomeSuccess() {
    OverlayLedger.save(context, settings, bill)
    open().use { it.execSQL("UPDATE transactions SET source='manual'") }
    assertEquals(OverlaySaveResult.CONFLICT, OverlayLedger.save(context, settings, bill))
    open().use { it.execSQL("UPDATE transactions SET source='screen', deleted_at='2026-12-02'") }
    assertEquals(OverlaySaveResult.DELETED, OverlayLedger.save(context, settings, bill))
    open().use { db ->
      assertEquals(0L, db.compileStatement("SELECT count(*) FROM transactions WHERE deleted_at IS NULL").use { it.simpleQueryForLong() })
    }
  }

  @Test fun incompatibleDatabaseCannotBeWrittenOrUpgradedByTheOverlay() {
    for (version in listOf(2, 4)) {
      open().use { it.version = version }
      assertThrows(IllegalStateException::class.java) { OverlayLedger.save(context, settings, bill) }
      open().use { db ->
        assertEquals(version, db.version)
        assertEquals(0L, db.compileStatement("SELECT count(*) FROM transactions").use { it.simpleQueryForLong() })
      }
    }
  }

  @Test fun missingBackupStateRollsBackTheEntireWrite() {
    open().use { it.execSQL("DELETE FROM backup_state") }
    assertThrows(IllegalStateException::class.java) { OverlayLedger.save(context, settings, bill) }
    open().use { db ->
      assertEquals(0L, db.compileStatement("SELECT count(*) FROM transactions").use { it.simpleQueryForLong() })
    }
  }
}
