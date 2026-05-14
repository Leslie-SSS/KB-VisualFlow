-- name: CreateImage :one
INSERT INTO images (
    id, filename, original_name, file_path, file_size, mime_type, expires_at
) VALUES (
    ?, ?, ?, ?, ?, ?, ?
)
RETURNING *;

-- name: GetImage :one
SELECT * FROM images WHERE id = ? LIMIT 1;

-- name: GetExpiredImages :many
SELECT * FROM images WHERE expires_at IS NOT NULL AND expires_at < ?;

-- name: DeleteImage :exec
DELETE FROM images WHERE id = ?;

-- name: ListImages :many
SELECT * FROM images ORDER BY created_at DESC;
