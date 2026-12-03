# LynxPrompt for Confluence: privacy

LynxPrompt for Confluence is a Forge app for Confluence Cloud. It runs entirely on Atlassian's Forge platform. It makes no calls to outside servers and sends no data to us or anyone else.

## What the app stores

The app stores its data in Forge storage, which Atlassian hosts for the Confluence site where the app is installed:

- **Rulesets:** their name, ID, space, page references, overrides and named targets.
- **Published revisions:** the rendered rules, the Confluence page versions they were built from, a content digest, when the revision was published, and the Atlassian account ID and display name of the person who published it. Revisions are kept until the ruleset is deleted.
- **Check reports:** the repository, path and format checked, the verdict, the revision seen, the changed rule names, the time, the client name the agent sent, and the account ID and display name of the person or agent session that ran the check. Each report expires after 90 days. The newest check of each target stays as its Fleet row until the ruleset is deleted.
- **Saved copies:** a file a user saved for a target, kept for 30 days for that user.

The app reads Confluence pages only as the signed-in user, with that user's own permissions. It does not store page content beyond the rendered rules of published revisions.

## Who can see it

People and agents see data only for pages they may view in Confluence. Fleet, history and checks hide anything that comes from a page the caller cannot read.

## Deleting data

Deleting a ruleset in the app removes its revisions, reports, Fleet rows and saved copies. When the app is uninstalled, Atlassian deletes the app's Forge storage under its own retention rules.

## Contact

Questions: https://github.com/GeiserX/LynxPrompt/issues, or lynxprompt@geiser.cloud.
