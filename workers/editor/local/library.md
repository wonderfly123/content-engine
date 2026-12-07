# The library: putting clips and photos in Assets

Use this when the person wants to put clips or photos in Assets, or add footage to the library.

Raw files go in with `start_asset_upload` (name, exact size, `md5 -q <file>`, `local_path`, optional `event_name`),
then run every line it returns (`get_asset_upload_links` for the rest of a big file), then `finish_asset_upload`. One
file at a time; the app tags it, a video a minute or two later. If it answers `already_in_library` or `deleted_before`,
tell the person and upload only if they say so. Finished cuts never go this way: they use `start_cut_upload`
(`upload.md`).
