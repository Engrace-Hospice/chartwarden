# M31: stopping video, revocation and rollback

Operator runbook for CW-TX-05. No agreement is asserted here; only a person marks a register row signed.

## Before video can be used in production

All of: the vendor's register row in `compliance/vendor-agreements.yaml` signed and in force (deployed),
`TELEHEALTH_PRODUCTION_PHI_ENABLED=true`, the three `TELEHEALTH_*` secrets, and the platform flag
`telehealth.vendor_media_platform_enabled` enabled (platform-global row, platform operator).
Never set `TELEHEALTH_SYNTHETIC_ONLY` in production.

## Stop video

Disable the platform flag `telehealth.vendor_media_platform_enabled`, or activate its kill switch. No
restart.

- New rooms, participant tokens and recordings are refused on the next call.
- Ending open visits takes up to about a minute after the switch goes off: recordings are stopped, vendor
  rooms are deleted and the visits are recorded as ended. A visit ended this way cannot resume on video
  after the switch is restored.
- An unreadable platform flag counts as off: new calls are refused and open visits are ended.
- Participant tokens issued before the switch are not revoked and keep their one-hour lifetime; the room
  they name is deleted. That deleting a room ejects its participants is taken from the vendor's
  documentation and has not been tested against the vendor.
- The admin halt-recording action stops the vendor recording first. If the vendor does not confirm, it
  answers 503 and the visit stays marked as recording.
- Starting and stopping a recording have not been tested against the vendor either: after a switch-off or
  a halt, check the vendor's console.
- A room the vendor will not close is retried every minute; for a visit already recorded as ended, only
  for a day after it was opened or ended.
- A recording stop the vendor does not confirm is not retried once the room is closed. The visit keeps its
  recording flags and recording id.
- Look for `m31.telehealth-switch-off` in the backend log (and the job's failure alert), and check the
  vendor's console for rooms still open, recordings still running and rooms older than a day.

## Remove the vendor

1. Switch off.
2. Confirm that no room is open and no recording is running.
3. Only then revoke the vendor credentials and remove the `TELEHEALTH_*` values. With the values gone,
   ending a visit or stopping a recording answers 503 and nothing is told to the vendor; close them in the
   vendor's console.
4. Record who, when and why; notify the privacy officer.

Restore: re-enable only after the reason for stopping is closed.

## Rollback

No migration. Before any rollback past this gate, confirm the vendor values are absent from the
production environment.
