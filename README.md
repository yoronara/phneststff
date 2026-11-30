# 📱 Phone UI for SillyTavern

Text messages, group chats, X posts, Instagram posts, stories and profiles, and an iPhone lock screen inside your chat. Every character gets their own profile picture, and a photo bank that the bot posts from at random, without repeats.

## Installation

1. In SillyTavern, open **Extensions** (the blocks icon) → **Install extension**.
2. Paste this repository's link and save.
3. The settings panel shows up under **Extensions → 📱 Phone UI**.

If you were using your own regex scripts or prompt toggles for phone screens, turn them off so nothing renders twice.

## Settings panel

- **Add person**: name and aliases. Aliases make the picture show up even when the bot uses another name (e.g. "Ghost" for "Simon").
- **Circle**: tap it to pick the profile picture. It is uploaded straight into your ST.
- **Arrow**: opens that person's options.
  - **Wallpaper**: the background of their phone's lock screen.
  - **Instagram**: handle, display name, bio, posts, followers, following, highlights and button (Follow, Following or Edit profile).
  - **X / Twitter**: handle, display name and followers. It can (and should) be different from Instagram.
  - **Photos**: add several at once and write a short description for each one, preferably in English (it is only for the bot, never shown as a caption). Choose what each photo is for: **Perfil** (already posted before the story, shown on the grid), **Posts**, **Stories** or **Posts e stories**. A photo never comes out twice in the same chat.
- **Aplicar e recarregar chat** ("Apply and reload chat"): use it after editing. The button is highlighted when there are unsaved changes.
- **Importar / Exportar** ("Import / Export"): saves and loads everyone in a `.json` file. Handy for backups or for moving to another ST.
- **Instructions and reminder**: the extension already teaches the bot all the tags. Depth controls where they go in the prompt.

## 📱 Post button

Next to the chat box there is a 📱 button. Tap it, choose **Post insta**, **Story** or **Post no X**, pick who is posting, tap a photo (or leave it random; on X, no photo by default), write the caption and tap **Colocar na mensagem**. The tag is written into your message for you, photo included.

## Tags

The bot uses these on its own. You can also write them in your messages.

### Text messages

```
[[sms:Name|Today 07:52]]
:: received message
>> sent message
[[/sms]]
```

`<<` also works instead of `::`.

### Group chat

```
[[grupo:Group name|4 members]]
@Name: message from someone in the group
>> sent message
[[/grupo]]
```

`group` and `gc` also work instead of `grupo`.

For texts and groups: one message per line, **no blank lines** inside the block, and one blank line before and after it.

### X post

```
[[x:Name|2m|post text|12 likes, 3 reposts, 1 reply, 400 views, 2 bookmarks]]
```

X posts can carry a photo too: use the 📱 button and pick one.

The numbers are optional. Without them, the extension makes up numbers that fit the account's size.

### Instagram post

```
[[post:Name|caption|200 likes, 4 comments]]
```

The photo is picked at random from that person's free photos for posts. Before each response the bot is told which photo a new post would use, and which photos were already posted, so it describes the right one. Once posted, the photo is saved in the message and never changes. If the caption is just the photo description, the card hides it.

### Story

```
[[story:Name|text on top]]
```

### Instagram profile

```
[[ig:Name]]
```

The grid shows the posts made in the chat first, then the photos marked as "on profile". The post count goes up with them. If you delete the message or swipe away, the post leaves the feed.

### Lock screen (iPhone)

```
[[lock:Name|07:52|Monday, 25 November]]
♪ Song title — Artist
! Ana: you up?
! Instagram: leo liked your photo
! Missed call: Mom
[[/lock]]
```

The `♪` line (music playing) and the `!` lines (notifications) are optional. A notification can come from a person in the panel (shown with their picture) or from an app: Instagram, X, Messages, WhatsApp, Spotify, Mail, Gmail, Phone, Missed call, Calendar, Discord, Tinder. The wallpaper is the phone owner's, set in the panel.

### Rescue

If the bot forgets the tag and writes the conversation like this:

```
Name · Today 07:53
message
another message
Delivered
```

the extension still turns it into a text message card.

## Test message

Paste this into a message, swapping the names for your characters':

```
[[sms:Ana|Today 07:52]]
:: you up?
>> no
[[/sms]]

[[grupo:squad|3 members]]
@Ana: who's coming tonight
@Leo: me
>> maybe
[[/grupo]]

[[x:Ana|2m|coffee first, people later|8 likes]]

[[post:Ana|sunday reset|120 likes, 4 comments]]

[[story:Leo|gym at 6am]]

[[ig:Ana]]

[[lock:Ana|07:52|Monday, 25 November]]
♪ Song — Artist
! Leo: you up?
[[/lock]]
```

## Notes

- Names that aren't in the panel show their initial instead of a picture.
- Photos are saved in your ST's `user/images/PhoneUI` folder. The exported file only stores their paths, not the images.
- Quotes inside the cards use the normal text color instead of the theme's dialogue color.
- The settings panel is in Portuguese.
