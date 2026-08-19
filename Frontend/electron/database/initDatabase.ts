import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { loadBetterSqlite3 } from '../lib/nativeLoader';
import { seedClinicalData } from './seedClinicalPresets';
import { logger } from '../utils/logger';

const CURRENT_SCHEMA_VERSION = 4;

/**
 * Initialize SQLite database with all tables.
 * Uses PRAGMA user_version to skip redundant migration checks on subsequent boots.
 */
export async function initializeDatabase(): Promise<void> {
    const Database = loadBetterSqlite3();
    const dbPath = path.join(app.getPath('userData'), 'shri-ram-physio.db');
    logger.info('db', 'Database path', { path: dbPath });

    const dbDir = path.dirname(dbPath);
    if (!fs.existsSync(dbDir)) {
        fs.mkdirSync(dbDir, { recursive: true });
    }

    const dbExists = fs.existsSync(dbPath);
    const db = new Database(dbPath);

    try {
        db.exec(`
          PRAGMA foreign_keys = ON;
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = NORMAL;
          PRAGMA temp_store = MEMORY;
          PRAGMA cache_size = -64000;
          PRAGMA mmap_size = 268435456;
        `);

        if (dbExists) {
            const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='patients'").get();
            if (tables) {
                const versionRow = db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
                const currentVersion = versionRow?.user_version ?? 0;

                if (currentVersion >= CURRENT_SCHEMA_VERSION) {
                    logger.info('db', 'Database already at latest schema version', { version: currentVersion });
                    return;
                }

                logger.info('db', 'Running schema migrations', { fromVersion: currentVersion, targetVersion: CURRENT_SCHEMA_VERSION });
                runIncrementalMigrations(db);
                db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
                seedClinicalData(db);
                return;
            }
        }

        // Fresh database: create all tables with full schema
        logger.info('db', 'Creating fresh database with all tables');
        createAllTables(db);
        db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
        seedClinicalData(db);

    } catch (error) {
        logger.error('db', 'Database initialization failed', { error: error instanceof Error ? error.message : String(error) });
        throw error;
    } finally {
        db.close();
    }
}

function runIncrementalMigrations(db: any): void {
    // 1. Check patients.uhid nullable
    const cols: Array<{ name: string; notnull: number }> = db.prepare('PRAGMA table_info(patients);').all() as any;
    const uhidCol = cols.find(c => c.name === 'uhid');
    if (uhidCol && uhidCol.notnull === 1) {
        logger.info('db', 'Migrating local DB: making patients.uhid nullable');
        db.exec('PRAGMA foreign_keys = OFF;');
        db.exec('BEGIN;');
        try {
            db.exec(`
              CREATE TABLE patients_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                first_name TEXT NOT NULL,
                last_name TEXT NOT NULL,
                age INTEGER NOT NULL,
                gender TEXT NOT NULL,
                phone TEXT NOT NULL,
                uhid TEXT UNIQUE,
                cloud_id INTEGER,
                sync_status TEXT NOT NULL DEFAULT 'PENDING',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_sync_at TEXT
              );
              INSERT INTO patients_new (
                id, first_name, last_name, age, gender, phone, uhid, cloud_id, sync_status, created_at, updated_at, last_sync_at
              )
              SELECT
                id, first_name, last_name, age, gender, phone, uhid, cloud_id, sync_status, created_at, updated_at, last_sync_at
              FROM patients;
              DROP TABLE patients;
              ALTER TABLE patients_new RENAME TO patients;
              COMMIT;
            `);
        } catch (e) {
            db.exec('ROLLBACK;');
            throw e;
        } finally {
            db.exec('PRAGMA foreign_keys = ON;');
        }
    }

    // 2. Invoices columns
    const invoiceCols: Array<{ name: string }> = db.prepare('PRAGMA table_info(invoices);').all() as any;
    const colNames = invoiceCols.map(c => c.name);

    if (!colNames.includes('transaction_id')) {
        db.exec('ALTER TABLE invoices ADD COLUMN transaction_id TEXT;');
    }
    if (!colNames.includes('payment_status')) {
        db.exec("ALTER TABLE invoices ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'unpaid';");
    }
    if (!colNames.includes('amount_paid')) {
        db.exec('ALTER TABLE invoices ADD COLUMN amount_paid REAL NOT NULL DEFAULT 0;');
    }
    if (!colNames.includes('discount')) {
        db.exec('ALTER TABLE invoices ADD COLUMN discount REAL NOT NULL DEFAULT 0;');
    }
    if (!colNames.includes('discount_type')) {
        db.exec("ALTER TABLE invoices ADD COLUMN discount_type TEXT NOT NULL DEFAULT 'amount';");
    }

    // 3. Clinical presets table & migration
    const existingTables: Array<{ name: string }> = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any;
    const tableNames = existingTables.map(t => t.name);

    if (!tableNames.includes('clinical_presets')) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS clinical_presets (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT NOT NULL,
              category TEXT NOT NULL,
              frequency INTEGER NOT NULL DEFAULT 0,
              cloud_id INTEGER,
              sync_status TEXT NOT NULL DEFAULT 'PENDING',
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              last_sync_at TEXT,
              UNIQUE(name, category)
            );
            CREATE INDEX IF NOT EXISTS clinical_presets_category_idx ON clinical_presets(category);
        `);
        if (tableNames.includes('diagnosis_presets')) {
            try {
                db.exec(`
                    INSERT OR IGNORE INTO clinical_presets (name, category, frequency, cloud_id, sync_status, created_at, updated_at, last_sync_at)
                    SELECT name, 'diagnosis', frequency, cloud_id, sync_status, created_at, updated_at, last_sync_at
                    FROM diagnosis_presets;
                `);
            } catch (e) {
                logger.error('db', 'Failed to migrate diagnosis_presets', { error: String(e) });
            }
        }
        if (tableNames.includes('exercise_presets')) {
            try {
                db.exec(`
                    INSERT OR IGNORE INTO clinical_presets (name, category, frequency, cloud_id, sync_status, created_at, updated_at, last_sync_at)
                    SELECT name, 'exercise', frequency, cloud_id, sync_status, created_at, updated_at, last_sync_at
                    FROM exercise_presets;
                `);
            } catch (e) {
                logger.error('db', 'Failed to migrate exercise_presets', { error: String(e) });
            }
        }
    }

    if (!tableNames.includes('diagnosis_shortcuts')) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS diagnosis_shortcuts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            shortcut TEXT NOT NULL UNIQUE,
            expands TEXT NOT NULL
          );
        `);
    }


    if (!tableNames.includes('session_note_templates')) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS session_note_templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            text TEXT NOT NULL UNIQUE,
            "order" INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
        `);
    }

    if (!tableNames.includes('treatment_sessions')) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS treatment_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            treatment_id INTEGER NOT NULL,
            session_number INTEGER NOT NULL,
            date TEXT,
            attended INTEGER NOT NULL DEFAULT 0,
            pain_before INTEGER,
            pain_after INTEGER,
            notes TEXT NOT NULL DEFAULT '',
            exercises_performed TEXT NOT NULL DEFAULT '',
            progress TEXT,
            cancelled INTEGER NOT NULL DEFAULT 0,
            no_show INTEGER NOT NULL DEFAULT 0,
            is_holiday INTEGER NOT NULL DEFAULT 0,
            rescheduled_date TEXT,
            cloud_id INTEGER,
            sync_status TEXT NOT NULL DEFAULT 'PENDING',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_sync_at TEXT,
            FOREIGN KEY (treatment_id) REFERENCES treatments(id) ON DELETE CASCADE
          );
          CREATE INDEX IF NOT EXISTS treatment_sessions_treatment_id_idx ON treatment_sessions(treatment_id);
          CREATE INDEX IF NOT EXISTS treatment_sessions_sync_status_idx ON treatment_sessions(sync_status);
          CREATE INDEX IF NOT EXISTS treatment_sessions_date_idx ON treatment_sessions(date);
          CREATE INDEX IF NOT EXISTS treatment_sessions_no_show_idx ON treatment_sessions(no_show);
          CREATE INDEX IF NOT EXISTS treatment_sessions_is_holiday_idx ON treatment_sessions(is_holiday);
        `);
    } else {
        const sessionCols = db.prepare("PRAGMA table_info(treatment_sessions)").all() as any[];
        const sessionColNames = sessionCols.map(c => c.name);
        if (!sessionColNames.includes('no_show')) {
            db.exec('ALTER TABLE treatment_sessions ADD COLUMN no_show INTEGER NOT NULL DEFAULT 0;');
        }
        if (!sessionColNames.includes('is_holiday')) {
            db.exec('ALTER TABLE treatment_sessions ADD COLUMN is_holiday INTEGER NOT NULL DEFAULT 0;');
        }
        db.exec('CREATE INDEX IF NOT EXISTS treatment_sessions_date_idx ON treatment_sessions(date);');
        db.exec('CREATE INDEX IF NOT EXISTS treatment_sessions_no_show_idx ON treatment_sessions(no_show);');
        db.exec('CREATE INDEX IF NOT EXISTS treatment_sessions_is_holiday_idx ON treatment_sessions(is_holiday);');
    }

    if (!tableNames.includes('expenses')) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category TEXT NOT NULL,
            amount REAL NOT NULL,
            date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            notes TEXT,
            cloud_id INTEGER,
            sync_status TEXT NOT NULL DEFAULT 'PENDING',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_sync_at TEXT
          );
        `);
    }
}

function createAllTables(db: any): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS patients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        age INTEGER NOT NULL,
        gender TEXT NOT NULL,
        phone TEXT NOT NULL,
        uhid TEXT UNIQUE,
        cloud_id INTEGER,
        sync_status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_sync_at TEXT
      );

      CREATE TABLE IF NOT EXISTS invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_number TEXT NOT NULL UNIQUE,
        patient_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        diagnosis TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        payment_method TEXT NOT NULL DEFAULT 'Cash',
        transaction_id TEXT,
        total REAL NOT NULL,
        discount REAL NOT NULL DEFAULT 0,
        discount_type TEXT NOT NULL DEFAULT 'amount',
        payment_status TEXT NOT NULL DEFAULT 'unpaid',
        amount_paid REAL NOT NULL DEFAULT 0,
        cloud_id INTEGER,
        sync_status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_sync_at TEXT,
        FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS invoices_patient_id_idx ON invoices(patient_id);

      CREATE TABLE IF NOT EXISTS treatments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        duration TEXT NOT NULL DEFAULT '',
        sessions INTEGER NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        amount REAL NOT NULL,
        cloud_id INTEGER,
        sync_status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_sync_at TEXT,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS treatments_invoice_id_idx ON treatments(invoice_id);

      CREATE TABLE IF NOT EXISTS clinical_presets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        frequency INTEGER NOT NULL DEFAULT 0,
        cloud_id INTEGER,
        sync_status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_sync_at TEXT,
        UNIQUE(name, category)
      );

      CREATE INDEX IF NOT EXISTS clinical_presets_category_idx ON clinical_presets(category);

      CREATE TABLE IF NOT EXISTS diagnosis_shortcuts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shortcut TEXT NOT NULL UNIQUE,
        expands TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS treatment_presets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        default_sessions INTEGER NOT NULL,
        price_per_session REAL NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS sync_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        table_name TEXT NOT NULL,
        record_id INTEGER NOT NULL,
        operation TEXT NOT NULL,
        status TEXT NOT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        synced_at TEXT
      );

      CREATE INDEX IF NOT EXISTS sync_logs_table_name_record_id_idx ON sync_logs(table_name, record_id);


      CREATE TABLE IF NOT EXISTS session_note_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL UNIQUE,
        "order" INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS treatment_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        treatment_id INTEGER NOT NULL,
        session_number INTEGER NOT NULL,
        date TEXT,
        attended INTEGER NOT NULL DEFAULT 0,
        pain_before INTEGER,
        pain_after INTEGER,
        notes TEXT NOT NULL DEFAULT '',
        exercises_performed TEXT NOT NULL DEFAULT '',
        progress TEXT,
        cancelled INTEGER NOT NULL DEFAULT 0,
        no_show INTEGER NOT NULL DEFAULT 0,
        is_holiday INTEGER NOT NULL DEFAULT 0,
        rescheduled_date TEXT,
        cloud_id INTEGER,
        sync_status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_sync_at TEXT,
        FOREIGN KEY (treatment_id) REFERENCES treatments(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS treatment_sessions_treatment_id_idx ON treatment_sessions(treatment_id);
      CREATE INDEX IF NOT EXISTS treatment_sessions_sync_status_idx ON treatment_sessions(sync_status);
      CREATE INDEX IF NOT EXISTS treatment_sessions_date_idx ON treatment_sessions(date);
      CREATE INDEX IF NOT EXISTS treatment_sessions_no_show_idx ON treatment_sessions(no_show);
      CREATE INDEX IF NOT EXISTS treatment_sessions_is_holiday_idx ON treatment_sessions(is_holiday);

      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        amount REAL NOT NULL,
        date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        notes TEXT,
        cloud_id INTEGER,
        sync_status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_sync_at TEXT
      );
    `);
}
