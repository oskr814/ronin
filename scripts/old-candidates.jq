# The images of candidates built before $limit, from GHCR's list: its id and
# its tags. One that also has another tag stays.
.[]
| .metadata.container.tags as $tags
| select(.created_at < $limit)
| select(($tags | length) > 0 and all($tags[]; test("^v[0-9]{4}\\.[0-9]{2}\\.[0-9]{2}-rc\\.[0-9]+(-amd64|-arm64)?$")))
| "\(.id) \($tags | join(" "))"
