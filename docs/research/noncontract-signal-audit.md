# Supplemental non-contract signal cross-check

These model-specific source and prepared expose checks explain why schedule-like flags are not recognized native weekly program contracts. They do not prove that the physical device lacks a native schedule; a different firmware or a future converter could expose one.

| Definition | Pinned source | Audit outcome |
| --- | --- | --- |
| Aqara::ZNYB01LM | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/lumi.ts#L189-L202) | Only generic light transition from bathroom heater's light extension; no editable weekly heating-plan contract. |
| Atlantic Group::100050768800 | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/atlantic.ts#L298-L304) | Radiator-with-light extension adds generic light transition; no detected heating schedule data contract. |
| Atlantic Group::GW003-AS-IN-TE-FC | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/atlantic.ts#L140-L167) | Programming operation enum selects setpoint/schedule/schedule-with-preheat/eco; no native plan transitions exposed or paired schedule codec. |
| Danfoss::Icon2 | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/danfoss.ts#L1144-L1151) | Per-endpoint schedule_type_used is STATE_GET regular/vacation selection, not writable schedule transitions. Do not query or infer weekly program. |
| Essentials::_TZE200_i48qyn9s | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/essentials.ts#L71-L125) | DP105 schedule_override_setpoint is a scalar temperature, not a plan. Auto mode alone does not establish a native MQTT weekly schedule. |
| HZC Electric::T000R_ZG | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/hzc_electric.ts#L91) | Numeric holiday_time refers to holiday timing, not complete weekly day intervals. |
| Nedis::ZBHTR20WT | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/nedis.ts#L11-L51) | DP108 schedule_mode is an on/off switch, with no plan slots exposed. |
| OWON::PCT504 | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/owon.ts#L1195) | Programming operation enum contains setpoint/eco and lacks editable weekly plan report/write in pinned definition. |
| Powernity::PO-THCO-EAU | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/tuya.ts#L11727) | Scalar holiday_temperature is not schedule data; no native weekly program codec detected. |
| THALEOS::THAH202001 | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/tuya.ts#L12455) | Scalar holiday_temperature is not schedule data; no native weekly program codec detected. |
| Vareo::HYT001ZB | [definition / converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/tuya.ts#L32564) | Scalar holiday_days/holiday_temperature do not define native weekly program transitions. |

No MQTT, mode changes, forced reads or physical tests were performed.
