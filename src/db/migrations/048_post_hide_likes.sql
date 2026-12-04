-- Instagram-style "Hide likes": the author can hide who liked a post (names, list and count) from everyone else.
ALTER TABLE posts ADD COLUMN hide_likes boolean NOT NULL DEFAULT false;
