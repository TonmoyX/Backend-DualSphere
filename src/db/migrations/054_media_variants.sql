-- Optimised copies uploaded together with a file (all made on the uploader's device, like Facebook / Instagram):
--   images: md     = ~1080 px WebP for feeds (the main file is the ≤ 2048 px version shown when opened)
--   videos: sd     = 360p MP4 for slow connections / data saver (the main file is the 720p version)
--           poster = still frame shown before the video plays
-- Shape: {"w":1920,"h":1080,"dur":12.5,"md":{"key":"…","url":"…","mime":"image/webp","size":123}, "sd":{…}, "poster":{…}}
-- Variant object keys are derived from the main key (<base>-md.webp, <base>-sd.mp4, <base>-poster.webp), so deleting a
-- file also deletes its copies.
ALTER TABLE media ADD COLUMN variants jsonb;
