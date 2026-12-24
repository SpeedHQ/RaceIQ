# Forgot dashboard password

Set a new password from a terminal on the computer running RaceIQ. You do not need the old one. Your recordings and settings stay as they are, and every device is signed out.

If RaceIQ was started with a `SERVER_PASSWORD` environment variable, that is your password. Remove the variable and restart RaceIQ before you reset it.

## Windows

1. Open PowerShell in the folder that contains `raceiq.exe`.
2. Run:

   ```powershell
   .\raceiq.exe auth reset
   ```

3. Type the new password twice. The characters are hidden while you type.

If you moved RaceIQ's data to a custom folder, run `$env:DATA_DIR = 'C:\path\to\RaceIQ-data'` first.

## Docker

```sh
docker exec -it raceiq ./raceiq auth reset
```

Type the new password twice.

## Running from source

```sh
DATA_DIR=/path/to/data bun apps/backend/src/index.ts auth reset
```

## Turn the password off instead

If you would rather have no password, replace `auth reset` with `auth disable --confirm-exposure`, for example:

```powershell
.\raceiq.exe auth disable --confirm-exposure
```

Anyone who can reach the dashboard can then read and change your data and use your AI chat. Only do this if the dashboard is reachable from your own PC alone.

## Still locked out?

If the reset says the access configuration is missing, the database was replaced or damaged. Restore your data folder from a backup, then try again. See [Get help](get-help.md) if that does not work.
