CREATE TABLE IF NOT EXISTS game_recall_vector (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    source_key text NOT NULL,
    source_revision text NOT NULL,
    embedding_model text NOT NULL,
    embedding real[] NOT NULL CHECK (cardinality(embedding) BETWEEN 1 AND 8192),
    PRIMARY KEY (account_id, role_id, source_key),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS game_account_recall (
    account_id text PRIMARY KEY CHECK (length(account_id) BETWEEN 1 AND 64),
    mode text NOT NULL DEFAULT 'hybrid' CHECK (mode IN ('hybrid','full_text','semantic')),
    updated_at timestamptz NOT NULL DEFAULT now()
);
