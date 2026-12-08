# Unified Personal aggregation UI inventory

2026-12-08. Authority: published Backend source inventory and permission matrix at commit `5074455fdd29c4bee805b1cd6968dd7e0c3ff8aa`. This inventory describes projections, not standalone domain completion.

| Supported family/source | Presentation | Canonical navigation / boundary |
| --- | --- | --- |
| Personal Task / Goal / Task change / notification | Work typed cards; Personal Task dates in Calendar; existing Personal modules remain authoritative | Personal Task/Goal detail; notifications open existing shell center |
| Project Task / pending assignment / Goal / workflow approval / Task change / notice | Work family filters and read-only source cards; Calendar actual dated Tasks/meetings | Existing Project Task detail (including history/approval source), Goal list, canonical Meeting detail; some notice destinations remain unavailable |
| Independent Team Task / Goal / assignment / history / notice | Work typed cards with Team context and original source identity | Team Work Task detail, Team Goals list; no generic aggregate mutation |
| Team confidential disclosure | Approval card with safe supplied metadata only | Exact disclosure detail destination not implemented in this Client; unavailable message, no sensitive case summary lookup |
| Team Calendar Event / Meeting | Existing Calendar grids and agenda, read-only projection | Canonical Meeting detail supported; Team event detail routing remains unavailable where no exact mapping exists |
| Company-owned Team | Same Team families, physical Company Space and supplied parent-context ID | Team identity retained; Company association never confers source permission |
| Team-associated Project | Original Project resources, deduplicated by concrete resourceType:id | Independent Project admission retained; no inferred custody or membership |
| Company/department/unit Goal | Work Goal cards with Company context and supplied logical/physical IDs/progress | Existing Company Goals list; exact child-scope Goal detail route remains unavailable |
| Company membership / notice | Work membership/notification family, safe source identity and action flag | Exact scope membership/notice destination remains unavailable unless represented by an existing canonical shell/source UI |
| Company financial approval | Work approval card | Existing Company approval detail, which reauthorizes actions |
| Company resource request / allocation | Distinct approval/assignment resource labels and source IDs | Exact detail destination unavailable in this Client; no generic approval button |
| Company room booking | Calendar read-only reservation with server identity and duration | Exact room booking destination unavailable; never turned into a Task estimate |
| Independent / Project / Team / Company Meeting | Calendar actual occurrence; Work invitation reference | Existing Meeting detail or shell invitation workflow; independent Meeting is grouped in the existing Personal layer with source identity and remains read-only |
| Social Goal / Challenge | Work SOCIAL_GOAL card, separate from Personal Goal even with equal UUID; supplied progress | Existing group Challenges or activity Goal/source page where descriptor maps; no Personal Goal editor |
| Assigned Social checklist commitment | Work commitment card with distinct resource type | Existing canonical activity page; no invented Social Task engine |
| Social activity / timed item | Work activity cards; Calendar SOCIAL_ACTIVITY/SOCIAL_ITEM date or timed projections; My Day external list | Existing authorized activity page; no invented Social Meeting |
| Social membership / join request | Work membership/approval cards; explicit source identity | Existing source group members page for supplied authorized descriptor; source guards remain authoritative |
| Social invitation | Work recipient invitation card | Recipient `/social/invitations/{id}` preview; never direct private-group content |
| Project/Team/Company/Conversation/Meeting invitation | Work invitation card | Existing shell invitation center; canonical per-kind acceptance/decline workflows remain independent |
| Social/Project/Team/Company/Conversation communication | Work reference card without body/caption/files | Canonical conversation UI; MESSAGE_ENTRY descriptor opens existing conversation, with current admission checks |
| Message notification / mention | Work distinct MESSAGE_NOTICE / MESSAGE_ENTRY labels and IDs | Existing messaging notification center or conversation; no body extracted from generic projection |
| Platform Support/Moderation notice | Work P4_NOTICE card | Existing Support route/notices; no private internal decision detail |
| Platform communication recipient | Work communication reference | Existing notification center Communications tab, which fetches full authorized canonical content |

Work requires one resource family per request and uses only published filters. Context names do not imply symmetrical capabilities. Social has no general Task or Meeting engine; Company has no native Task engine. Aggregation never grants Project membership from Team/Company references or Company access to private Personal data.

Work identity is concrete resourceType:id, not UUID or title alone. Calendar uses authoritative identity/occurrence identity; duplicate paths collapse, recurring occurrences remain distinct, multi-day segments do not inflate counts. Dates without a real end/duration display as date markers; no duration estimate is invented. Existing Personal Events/Time Blocks retain canonical editing; external rows cannot drag, resize or enter Personal mutation dialogs.

All aggregate query keys include actor, filter object and timezone/range. Filter changes start without a cursor, requests receive AbortSignal, opaque cursors remain unchanged, inactive caches have zero retention, focus/interval refresh reauthorizes current state. Whole-query denial/outage renders an error; protected cached projections are purged on authorization denial. No invented per-source availability metadata or confirmed zero is shown.
