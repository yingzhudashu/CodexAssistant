package site.codexassistant

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.time.Instant
import kotlinx.serialization.encodeToString

/** 手机记录使用应用私有 SQLite；它与服务器记录生命周期完全分开。 */
internal class LocalRecordStore(context: Context) :
    SQLiteOpenHelper(context.applicationContext, "codex-phone-records.db", null, 1) {
    @Synchronized
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE phone_tasks (task_id TEXT PRIMARY KEY NOT NULL, snapshot TEXT NOT NULL, updated_at TEXT NOT NULL)"
        )
        db.execSQL(
            "CREATE TABLE phone_archive (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, snapshot TEXT NOT NULL, archived_at TEXT NOT NULL, expires_at TEXT NOT NULL)"
        )
        db.execSQL("CREATE INDEX phone_archive_expiry_idx ON phone_archive(expires_at)")
        db.execSQL("CREATE INDEX phone_archive_task_idx ON phone_archive(task_id, id DESC)")
        db.execSQL("CREATE TABLE phone_suppressions (task_id TEXT PRIMARY KEY NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        error("本地记录数据库版本不匹配")
    }

    /** 快照中的新任务更新手机自己的副本；本机已删记录不会被服务器快照重新塞回。 */
    @Synchronized
    fun remember(tasks: List<TaskSnapshot>) {
        if (tasks.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            expire(db)
            for (task in tasks) {
                val suppressed =
                    db.query(
                            "phone_suppressions",
                            arrayOf("task_id"),
                            "task_id = ?",
                            arrayOf(task.id),
                            null,
                            null,
                            null,
                            "1",
                        )
                        .use { it.moveToFirst() }
                if (!suppressed) {
                    db.insertWithOnConflict(
                        "phone_tasks",
                        null,
                        ContentValues().apply {
                            put("task_id", task.id)
                            put("snapshot", wireJson.encodeToString(task))
                            put("updated_at", task.updatedAt)
                        },
                        SQLiteDatabase.CONFLICT_REPLACE,
                    )
                }
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun active(): List<TaskSnapshot> =
        readableDatabase
            .query(
                "phone_tasks",
                arrayOf("snapshot"),
                null,
                null,
                null,
                null,
                "updated_at DESC, task_id ASC",
            )
            .use { cursor ->
                buildList(cursor.count) {
                    while (cursor.moveToNext()) add(
                        wireJson.decodeFromString<TaskSnapshot>(cursor.getString(0))
                    )
                }
            }

    @Synchronized
    fun archived(): List<LocalArchivedRecord> {
        val db = writableDatabase
        db.beginTransaction()
        try {
            expire(db)
            val records =
                db.query(
                        "phone_archive",
                        arrayOf("id", "task_id", "snapshot", "archived_at", "expires_at"),
                        null,
                        null,
                        null,
                        null,
                        "id DESC",
                    )
                    .use { cursor ->
                        buildList(cursor.count) {
                            while (cursor.moveToNext()) add(
                                LocalArchivedRecord(
                                    id = cursor.getLong(0),
                                    taskId = cursor.getString(1),
                                    task = wireJson.decodeFromString(cursor.getString(2)),
                                    archivedAt = cursor.getString(3),
                                    expiresAt = cursor.getString(4),
                                )
                            )
                        }
                    }
            db.setTransactionSuccessful()
            return records
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun delete(taskId: String): Boolean {
        val db = writableDatabase
        db.beginTransaction()
        try {
            expire(db)
            val snapshot =
                db.query(
                        "phone_tasks",
                        arrayOf("snapshot"),
                        "task_id = ?",
                        arrayOf(taskId),
                        null,
                        null,
                        null,
                        "1",
                    )
                    .use { if (it.moveToFirst()) it.getString(0) else null } ?: return false
            archive(db, taskId, snapshot)
            db.setTransactionSuccessful()
            return true
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun clear(): Int {
        val db = writableDatabase
        db.beginTransaction()
        try {
            expire(db)
            val records =
                db.query(
                        "phone_tasks",
                        arrayOf("task_id", "snapshot"),
                        null,
                        null,
                        null,
                        null,
                        null,
                    )
                    .use { cursor ->
                        buildList {
                            while (cursor.moveToNext()) add(
                                cursor.getString(0) to cursor.getString(1)
                            )
                        }
                    }
            records.forEach { (taskId, snapshot) -> archive(db, taskId, snapshot) }
            db.setTransactionSuccessful()
            return records.size
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun restore(archiveId: Long): TaskSnapshot? {
        val db = writableDatabase
        db.beginTransaction()
        try {
            expire(db)
            val row =
                db.query(
                        "phone_archive",
                        arrayOf("task_id", "snapshot"),
                        "id = ? AND expires_at > ?",
                        arrayOf(archiveId.toString(), Instant.now().toString()),
                        null,
                        null,
                        null,
                        "1",
                    )
                    .use { if (it.moveToFirst()) it.getString(0) to it.getString(1) else null }
                    ?: return null
            val task = wireJson.decodeFromString<TaskSnapshot>(row.second)
            db.insertWithOnConflict(
                "phone_tasks",
                null,
                ContentValues().apply {
                    put("task_id", task.id)
                    put("snapshot", wireJson.encodeToString(task))
                    put("updated_at", task.updatedAt)
                },
                SQLiteDatabase.CONFLICT_REPLACE,
            )
            db.delete("phone_archive", "id = ?", arrayOf(archiveId.toString()))
            db.delete("phone_suppressions", "task_id = ?", arrayOf(row.first))
            db.setTransactionSuccessful()
            return task
        } finally {
            db.endTransaction()
        }
    }

    /** 永久清除手机回收站，但保留最小抑制键，避免活动服务器快照立刻把已清除记录带回。 */
    @Synchronized
    fun clearArchive(): Int {
        val db = writableDatabase
        db.beginTransaction()
        try {
            expire(db)
            val count = db.delete("phone_archive", null, null)
            db.setTransactionSuccessful()
            return count
        } finally {
            db.endTransaction()
        }
    }

    private fun archive(db: SQLiteDatabase, taskId: String, snapshot: String) {
        val now = Instant.now()
        db.insertOrThrow(
            "phone_archive",
            null,
            ContentValues().apply {
                put("task_id", taskId)
                put("snapshot", snapshot)
                put("archived_at", now.toString())
                put("expires_at", now.plusSeconds(30L * 24 * 60 * 60).toString())
            },
        )
        db.delete("phone_tasks", "task_id = ?", arrayOf(taskId))
        db.insertWithOnConflict(
            "phone_suppressions",
            null,
            ContentValues().apply { put("task_id", taskId) },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    private fun expire(db: SQLiteDatabase) {
        db.delete("phone_archive", "expires_at <= ?", arrayOf(Instant.now().toString()))
    }
}
