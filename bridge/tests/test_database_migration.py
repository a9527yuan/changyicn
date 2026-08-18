import sqlite3
import unittest
from pathlib import Path


def unique_index_columns(connection, table):
    unique_indexes = [
        row[1]
        for row in connection.execute(f"PRAGMA index_list({table})")
        if row[2]
    ]
    return max(
        ([row[2] for row in connection.execute(f"PRAGMA index_info({index})")] for index in unique_indexes),
        key=len,
    )


class ProductSceneDeduplicationMigrationTests(unittest.TestCase):
    def test_adds_hash_columns_unique_mapping_and_job_cascade(self):
        db = sqlite3.connect(":memory:")
        migrations = Path(__file__).parents[2] / "migrations"
        for migration in sorted(migrations.glob("*.sql")):
            db.executescript(migration.read_text(encoding="utf-8"))

        job_columns = {row[1] for row in db.execute("PRAGMA table_info(jobs)")}
        scene_columns = {row[1] for row in db.execute("PRAGMA table_info(scenes)")}
        unique_columns = {row[1]: row for row in db.execute("PRAGMA table_info(wash_scene_uniques)")}
        self.assertIn("main_asset_hash", job_columns)
        self.assertIn("source_asset_hash", scene_columns)
        self.assertEqual("0", unique_columns["ready"][4])
        self.assertEqual(
            ["owner_id", "product_hash", "scene_hash"],
            unique_index_columns(db, "wash_scene_uniques"),
        )
        foreign_keys = {
            row[3]: (row[2], row[6])
            for row in db.execute("PRAGMA foreign_key_list(wash_scene_uniques)")
        }
        self.assertEqual(("jobs", "CASCADE"), foreign_keys["job_id"])
        self.assertEqual(("scenes", "CASCADE"), foreign_keys["scene_id"])
        manifest_columns = {row[1] for row in db.execute("PRAGMA table_info(wash_submission_scenes)")}
        self.assertEqual(
            {"submission_job_id", "position", "source_name", "scene_hash", "classification", "producer_job_id", "producer_scene_id", "producer_position", "producer_job_status"},
            manifest_columns,
        )
        manifest_foreign_keys = {row[3]: (row[2], row[6]) for row in db.execute("PRAGMA foreign_key_list(wash_submission_scenes)")}
        self.assertEqual({"submission_job_id": ("jobs", "CASCADE")}, manifest_foreign_keys)

        db.execute(
            "INSERT INTO principals(id,kind,display_name,created_at,updated_at) "
            "VALUES('owner','customer','Owner','now','now')"
        )
        db.execute(
            "INSERT INTO jobs(id,status,owner_id,created_at,updated_at) "
            "VALUES('job-1','draft','owner','now','now')"
        )
        db.execute(
            "INSERT INTO scenes(id,job_id,position,source_name,group_name) "
            "VALUES('scene-1','job-1',0,'scene.png','wash')"
        )
        mapping = ("owner", "a" * 64, "b" * 64, "job-1", "scene-1", "now")
        db.execute("INSERT INTO wash_scene_uniques(owner_id,product_hash,scene_hash,job_id,scene_id,created_at) VALUES(?,?,?,?,?,?)", mapping)
        self.assertEqual(db.execute("SELECT ready FROM wash_scene_uniques").fetchone()[0], 0)
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE wash_scene_uniques SET ready=2")
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("INSERT INTO wash_scene_uniques(owner_id,product_hash,scene_hash,job_id,scene_id,created_at) VALUES(?,?,?,?,?,?)", mapping)

        db.execute("DELETE FROM jobs WHERE id='job-1'")
        self.assertEqual(db.execute("SELECT COUNT(*) FROM wash_scene_uniques").fetchone()[0], 0)
        db.execute(
            "INSERT INTO jobs(id,status,owner_id,created_at,updated_at) "
            "VALUES('job-2','draft','owner','now','now')"
        )
        db.execute(
            "INSERT INTO scenes(id,job_id,position,source_name,group_name) "
            "VALUES('scene-2','job-2',0,'scene.png','wash')"
        )
        db.execute(
            "INSERT INTO wash_scene_uniques(owner_id,product_hash,scene_hash,job_id,scene_id,created_at) VALUES(?,?,?,?,?,?)",
            ("owner", "a" * 64, "b" * 64, "job-2", "scene-2", "now"),
        )
        db.execute(
            "INSERT INTO wash_submission_scenes VALUES(?,?,?,?,?,?,?,?,?)",
            ("job-2", 0, "scene.png", "b" * 64, "duplicate", "external-job", "external-scene", 4, "completed"),
        )
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute(
                "INSERT INTO wash_submission_scenes VALUES(?,?,?,?,?,?,?,?,?)",
                ("job-2", 1, "again.png", "b" * 64, "duplicate", "other-job", "other-scene", 5, "draft"),
            )
        self.assertEqual(db.execute("SELECT producer_job_id FROM wash_submission_scenes").fetchone()[0], "external-job")
        db.execute("DELETE FROM jobs WHERE id='job-2'")
        self.assertEqual(db.execute("SELECT COUNT(*) FROM wash_submission_scenes").fetchone()[0], 0)


class MultiOutputMigrationTests(unittest.TestCase):
    def test_rebuilds_broken_foreign_keys_preserves_data_and_allows_wide(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""
        PRAGMA foreign_keys=ON;
        CREATE TABLE jobs (
          id TEXT PRIMARY KEY, status TEXT NOT NULL, owner_id TEXT NOT NULL,
          main_asset_key TEXT, keep_replacement INTEGER NOT NULL DEFAULT 0,
          conflict_strategy TEXT NOT NULL DEFAULT 'resume', created_at TEXT NOT NULL,
          confirmed_at TEXT, updated_at TEXT NOT NULL, task_type TEXT NOT NULL,
          prompt TEXT, model TEXT, image_ratio TEXT CHECK (image_ratio IS NULL OR image_ratio IN ('auto','square','landscape','portrait','source')),
          messages_json TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE jobs_legacy(id TEXT PRIMARY KEY);
        CREATE TABLE scenes (
          id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs_legacy(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, source_name TEXT NOT NULL, group_name TEXT NOT NULL,
          source_asset_key TEXT, group_status TEXT NOT NULL DEFAULT 'pending', UNIQUE(job_id,position)
        );
        CREATE TABLE steps (
          id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs_legacy(id) ON DELETE CASCADE,
          scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE, step_index INTEGER NOT NULL,
          kind TEXT NOT NULL, output_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
          retry_count INTEGER NOT NULL DEFAULT 0, result_asset_key TEXT, error TEXT, started_at TEXT,
          finished_at TEXT, claimed_at TEXT, lease_until TEXT, claim_token TEXT, terminal_token TEXT,
          terminal_outcome TEXT, UNIQUE(scene_id,step_index)
        );
        CREATE TABLE image_references (
          id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs_legacy(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, source_name TEXT NOT NULL, asset_key TEXT, UNIQUE(job_id,position)
        );
        INSERT INTO jobs_legacy VALUES('old');
        INSERT INTO jobs VALUES('old','completed','owner',NULL,0,'resume','2026-07-18',NULL,'2026-07-18','image_reference_edit','p','gpt-image-2','square','[]');
        INSERT INTO scenes VALUES('scene-old','old',0,'old.png','group',NULL,'pending');
        INSERT INTO steps VALUES('step-old','old','scene-old',0,'replace','old.png','succeeded',0,'result',NULL,NULL,'2026-07-18',NULL,NULL,NULL,NULL,NULL);
        INSERT INTO image_references VALUES('ref-old','old',0,'ref.png','asset');
        """)
        migration = Path(__file__).parents[2] / "migrations" / "0005_repair_multi_output_schema.sql"
        db.executescript(migration.read_text(encoding="utf-8"))
        self.assertEqual(db.execute("SELECT COUNT(*) FROM steps WHERE id='step-old'").fetchone()[0], 1)
        self.assertEqual(db.execute("SELECT COUNT(*) FROM image_references WHERE id='ref-old'").fetchone()[0], 1)
        self.assertEqual(db.execute("PRAGMA foreign_key_list(scenes)").fetchone()[2], "jobs")
        self.assertEqual({row[2] for row in db.execute("PRAGMA foreign_key_list(steps)")}, {"jobs", "scenes"})
        db.execute("INSERT INTO jobs(id,status,owner_id,created_at,updated_at,task_type,image_ratio) VALUES('new','draft','owner','now','now','image_generation','wide')")
        db.execute("INSERT INTO scenes(id,job_id,position,source_name,group_name) VALUES('scene-new','new',0,'out.png','image-results')")
        db.execute("INSERT INTO steps(id,job_id,scene_id,step_index,kind,output_name) VALUES('step-new','new','scene-new',0,'replace','out.png')")
        db.execute("INSERT INTO image_references(id,job_id,position,source_name) VALUES('ref-new','new',0,'ref.png')")
        self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])


class AdaptiveRuntimeMigrationTests(unittest.TestCase):
    def test_adds_retry_schedule_and_safe_single_channel_defaults(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""
        CREATE TABLE steps (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          lease_until TEXT
        );
        CREATE TABLE bridge_status (
          singleton INTEGER PRIMARY KEY,
          heartbeat_at TEXT NOT NULL,
          reported_at TEXT NOT NULL,
          models_json TEXT NOT NULL
        );
        INSERT INTO steps VALUES('step-1', 'pending', NULL);
        INSERT INTO bridge_status VALUES(1, '2026-07-27T00:00:00.000Z', '2026-07-27T00:00:00.000Z', '[]');
        """)

        migration = Path(__file__).parents[2] / "migrations" / "0010_adaptive_bridge_runtime.sql"
        db.executescript(migration.read_text(encoding="utf-8"))

        step_columns = {row[1] for row in db.execute("PRAGMA table_info(steps)")}
        bridge_columns = {row[1] for row in db.execute("PRAGMA table_info(bridge_status)")}
        self.assertIn("next_attempt_at", step_columns)
        self.assertEqual(
            {
                "mode", "max_workers", "active_workers", "degraded_until",
                "degrade_reason", "auth_blocked",
            } - bridge_columns,
            set(),
        )
        row = db.execute(
            "SELECT mode,max_workers,active_workers,degraded_until,degrade_reason,auth_blocked "
            "FROM bridge_status WHERE singleton=1"
        ).fetchone()
        self.assertEqual(row, ("single", 1, 0, None, None, 0))
        indexes = {row[1] for row in db.execute("PRAGMA index_list(steps)")}
        self.assertIn("idx_steps_retry_eligibility", indexes)



class WatermarkRemovalMigrationTests(unittest.TestCase):
    def test_accepts_watermark_jobs_and_preserves_legacy_rows(self):
        db = sqlite3.connect(":memory:")
        db.execute("PRAGMA foreign_keys=ON")
        migrations = Path(__file__).parents[2] / "migrations"
        for migration in sorted(migrations.glob("*.sql")):
            db.executescript(migration.read_text(encoding="utf-8"))

        db.execute(
            "INSERT INTO principals(id,kind,display_name,created_at,updated_at) "
            "VALUES('owner','customer','Owner','now','now')"
        )
        for index, task_type in enumerate((
            "sofa_pipeline", "image_generation", "image_reference_edit"
        )):
            db.execute(
                "INSERT INTO jobs(id,status,owner_id,task_type,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                (f"job-{index}", "draft", "owner", task_type, "now", "now"),
            )
        db.execute(
            "INSERT INTO jobs(id,status,owner_id,task_type,workflow_type,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
            ("job-3", "draft", "owner", "image_reference_edit", "watermark_removal", "now", "now"),
        )

        self.assertEqual(
            [row[0] for row in db.execute("SELECT task_type FROM jobs ORDER BY id")],
            ["sofa_pipeline", "image_generation", "image_reference_edit", "image_reference_edit"],
        )
        job_columns = {row[1] for row in db.execute("PRAGMA table_info(jobs)")}
        self.assertIn("workflow_type", job_columns)
        self.assertIn("watermark_logo_asset_key", job_columns)
        self.assertEqual(
            "watermark_removal",
            db.execute("SELECT workflow_type FROM jobs WHERE id='job-3'").fetchone()[0],
        )
        scene_columns = {row[1] for row in db.execute("PRAGMA table_info(scenes)")}
        self.assertTrue({"source_type", "source_width", "source_height"} <= scene_columns)
        step_columns = {row[1] for row in db.execute("PRAGMA table_info(steps)")}
        self.assertIn("watermark_outcome", step_columns)
        db.execute(
            "INSERT INTO scenes(id,job_id,position,source_name,group_name) "
            "VALUES('watermark-scene','job-3',0,'source.png','watermark')"
        )
        db.execute(
            "INSERT INTO steps(id,job_id,scene_id,step_index,kind,output_name) "
            "VALUES('watermark-step','job-3','watermark-scene',0,'replace','output.png')"
        )
        db.execute("UPDATE steps SET watermark_outcome=NULL")
        db.execute("UPDATE steps SET watermark_outcome='removed'")
        db.execute("UPDATE steps SET watermark_outcome='not_found'")
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE steps SET watermark_outcome='invalid'")
        self.assertEqual([], db.execute("PRAGMA foreign_key_check").fetchall())
if __name__ == "__main__":
    unittest.main()




