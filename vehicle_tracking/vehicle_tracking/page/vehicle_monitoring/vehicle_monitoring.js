frappe.pages['vehicle-monitoring'].on_page_load = function (wrapper) {
    // Leaflet is pinned and loaded here so the page does not depend on its .html template.
    if (window.L) return vm_build_page(wrapper);
    frappe.require([
        'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
        'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
    ], () => vm_build_page(wrapper));
};

function vm_build_page(wrapper) {
    const METHOD = 'vehicle_tracking.vehicle_tracking.page.vehicle_monitoring.vehicle_monitoring.get_vehicle_positions';
    const DEFAULT_CENTER = [-1.286389, 36.817223];
    const DEFAULT_ZOOM = 10;
    const REFRESH_MS = 10000;
    const MAX_NOTIFICATIONS = 50;
    const ICON_BASE = '/assets/vehicle_tracking/icons/';
    const esc = (v) => frappe.utils.escape_html(v == null ? '' : String(v));

    const page = frappe.ui.make_app_page({
        parent: wrapper,
        title: __('Vehicle Monitoring'),
        single_column: true
    });
    page.set_primary_action(__('Refresh'), () => refresh(), 'refresh');

    inject_styles();

    // Everything (map + controls + alerts) lives inside .vm-wrap, which is
    // position:relative, so the overlays are anchored to the map, not the window.
    $(page.main).html(`
        <div class="vm-wrap">
            <div id="vm-map" class="vm-map"></div>
            <div class="vm-controls">
                <input type="text" id="vm-search" class="vm-search" placeholder="${__('Search vehicle...')}" autocomplete="off">
                <button type="button" id="vm-refresh" class="vm-btn" title="${__('Refresh now')}">
                    <i class="fa fa-refresh"></i>
                </button>
                <button type="button" id="vm-fit" class="vm-btn" title="${__('Show all vehicles')}">
                    <i class="fa fa-expand"></i>
                </button>
                <span id="vm-status" class="vm-status"></span>
            </div>
            <div id="vm-notif-panel" class="vm-notif-panel" style="display:none;">
                <div class="vm-notif-head">
                    <b>${__('Notifications')}</b>
                    <span id="vm-notif-close" class="vm-notif-close" title="${__('Clear and close')}">&times;</span>
                </div>
                <div id="vm-notif-list" class="vm-notif-list"></div>
            </div>
        </div>
    `);

    const $wrap = $(page.main).find('.vm-wrap');

    // ---------- Map ----------
    const map = L.map('vm-map').setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);

    // Size the map to the space left under the navbar/page header.
    function fit_height() {
        const top = $wrap.offset().top - $(window).scrollTop();
        $wrap.css('height', Math.max(420, window.innerHeight - top - 16) + 'px');
        map.invalidateSize();
    }
    fit_height();
    setTimeout(fit_height, 300);
    $(window).on('resize.vehicle_monitoring', fit_height);

    // Keep clicks/scrolls on the overlays from moving or zooming the map.
    L.DomEvent.disableClickPropagation($wrap.find('.vm-controls')[0]);
    L.DomEvent.disableClickPropagation($wrap.find('#vm-notif-panel')[0]);
    L.DomEvent.disableScrollPropagation($wrap.find('#vm-notif-panel')[0]);

    // ---------- Markers ----------
    const markers = {};          // vehicle id -> L.marker
    let highlightedId = null;
    let firstLoad = true;
    let inFlight = false;

    function truck_icon(v) {
        const img = v.conn === 'Active' ? 'green.png' : 'red.png';
        const dir = Number(v.direction) || 0;
        return L.divIcon({
            className: 'truck-icon',
            html: `<div class="vm-truck">
                       <div class="vm-truck-img">
                           <img src="${ICON_BASE}${img}" class="vm-truck-body">
                           <img src="${ICON_BASE}arrowblue.png" class="vm-truck-arrow" style="transform: rotate(${dir}deg);">
                       </div>
                       <div class="vm-truck-name">${esc(v.name)}</div>
                   </div>`,
            iconSize: [70, 60],
            iconAnchor: [35, 18]
        });
    }

    function popup_html(v) {
        const trips = v.trips || [];
        let tripsHtml = `<div class="vm-muted">${__('No deliveries assigned')}</div>`;
        if (trips.length) {
            const rows = trips.map(trip => {
                const stops = trip.delivery_stops || [];
                if (!stops.length) {
                    return `<tr><td>${esc(trip.name)}</td><td>${esc(trip.custom_trip_status)}</td>
                            <td colspan="5" class="vm-muted vm-center">${__('No delivery stops')}</td></tr>`;
                }
                return stops.map((s, i) => `<tr>
                    ${i === 0 ? `<td rowspan="${stops.length}" class="vm-center">${esc(trip.name)}</td>
                                 <td rowspan="${stops.length}" class="vm-center">${esc(trip.custom_trip_status)}</td>` : ''}
                    <td>${esc(s.name)}</td>
                    <td class="vm-right">${esc(s.weight)}</td>
                    <td>${esc(s.location)}</td>
                    <td>${esc(s.contact_no)}</td>
                    <td>${esc(s.customer)}</td>
                </tr>`).join('');
            }).join('');
            tripsHtml = `
                <h4>${__('Delivery Trips')}</h4>
                <div class="vm-table-scroll">
                    <table class="vm-table">
                        <thead><tr>
                            <th>${__('Trip ID')}</th><th>${__('Status')}</th><th>${__('Delivery ID')}</th>
                            <th>${__('Net Weight')}</th><th>${__('Location')}</th><th>${__('Contact')}</th><th>${__('Customer')}</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>`;
        }
        return `<div class="vm-popup">
            <h4>${esc(v.name)}</h4>
            <div class="vm-muted"><i class="fa fa-map-marker"></i> ${esc(v.location)}</div>
            <div class="vm-stats">
                <span><b>${__('Speed')}:</b> ${esc(v.speed)} km/h</span>
                <span><b>${__('Direction')}:</b> ${esc(v.direction)}&deg;</span>
                <span><b>${__('Connection')}:</b> ${esc(v.conn)}</span>
            </div>
            <h4>${__('Driver Details')}</h4>
            <div class="vm-muted"><i class="fa fa-user-circle"></i> ${esc(v.driver_name)}</div>
            <div class="vm-muted"><i class="fa fa-mobile-phone"></i> ${esc(v.driver_number)}</div>
            ${tripsHtml}
        </div>`;
    }

    function upsert_marker(v) {
        const latlng = [v.lat, v.lon];
        const iconKey = `${v.conn}|${v.direction}|${v.name}`;
        const html = popup_html(v);
        let m = markers[v.id];
        if (m) {
            m.setLatLng(latlng);
            if (m._vmIconKey !== iconKey) {       // only rebuild the icon when it changed
                m.setIcon(truck_icon(v));
                m._vmIconKey = iconKey;
            }
            if (m._vmHtml !== html) {
                m.setPopupContent(html);
                m._vmHtml = html;
            }
        } else {
            m = L.marker(latlng, { icon: truck_icon(v) }).addTo(map);
            m.bindPopup(html, { maxWidth: 640, autoPanPadding: [50, 50] });
            m.on('mouseover', function () { this.openPopup(); });
            m._vmIconKey = iconKey;
            m._vmHtml = html;
            markers[v.id] = m;
        }
        m._vmName = String(v.name || '').toLowerCase();
    }

    function remove_stale(vehicles) {
        const live = new Set(vehicles.map(v => String(v.id)));
        Object.keys(markers).forEach(id => {
            if (!live.has(String(id))) {
                map.removeLayer(markers[id]);
                delete markers[id];
                if (String(highlightedId) === String(id)) highlightedId = null;
            }
        });
    }

    function fit_all() {
        const pts = Object.values(markers).map(m => m.getLatLng());
        if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 14 });
        else map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    }

    // ---------- Search / highlight ----------
    function apply_highlight() {
        Object.entries(markers).forEach(([id, m]) => {
            if (m._icon) m._icon.classList.toggle('vm-highlight', String(id) === String(highlightedId));
        });
    }

    function search(query) {
        query = (query || '').trim().toLowerCase();
        if (!query) {
            highlightedId = null;
            apply_highlight();
            fit_all();
            return;
        }
        const hit = Object.entries(markers).find(([, m]) => m._vmName.includes(query));
        if (hit) {
            highlightedId = hit[0];
            map.setView(hit[1].getLatLng(), 14, { animate: true });
            apply_highlight();
        } else {
            highlightedId = null;
            apply_highlight();
        }
    }
    $wrap.find('#vm-search').on('input', function () { search($(this).val()); });

    // ---------- Data ----------
    function set_status(text, isError) {
        $wrap.find('#vm-status').text(text).toggleClass('vm-status-error', !!isError);
    }

    function refresh() {
        if (inFlight) return;
        inFlight = true;
        $wrap.find('#vm-refresh i').addClass('fa-spin');
        frappe.call({
            method: METHOD,
            callback: function (r) {
                if (Array.isArray(r.message)) {
                    r.message.forEach(upsert_marker);
                    remove_stale(r.message);
                    if (firstLoad && r.message.length) { fit_all(); firstLoad = false; }
                    apply_highlight();
                    set_status(`${r.message.length} ${__('vehicles')} · ${frappe.datetime.now_time()}`);
                } else {
                    set_status(__('No data received'), true);
                }
            },
            error: function () { set_status(__('Update failed'), true); }
        }).always(function () {
            inFlight = false;
            $wrap.find('#vm-refresh i').removeClass('fa-spin');
        });
    }

    $wrap.find('#vm-refresh').on('click', () => refresh());
    $wrap.find('#vm-fit').on('click', () => { $wrap.find('#vm-search').val(''); search(''); });

    // Auto-refresh, but only while this page is on screen and the tab is visible.
    const timer = setInterval(function () {
        if (!document.body.contains(wrapper)) {            // page was torn down
            teardown();
            return;
        }
        if (document.hidden || !$(wrapper).is(':visible')) return;
        refresh();
    }, REFRESH_MS);

    $(wrapper).on('show', function () { fit_height(); refresh(); });

    // ---------- Notifications (realtime from Wialon webhook) ----------
    function on_notification(data) {
        const $item = $(`<div class="vm-notif-item"><b>${esc(data && data.name || __('Unknown'))}</b> - ${esc(data && data.text || __('Vehicle event received'))}</div>`);
        const $list = $wrap.find('#vm-notif-list');
        $list.prepend($item);
        $list.children().slice(MAX_NOTIFICATIONS).remove();
        $wrap.find('#vm-notif-panel').show();
    }
    if (window.__vm_notification_handler) frappe.realtime.off('wialon_notification', window.__vm_notification_handler);
    window.__vm_notification_handler = on_notification;
    frappe.realtime.on('wialon_notification', on_notification);

    $wrap.find('#vm-notif-close').on('click', function () {
        $wrap.find('#vm-notif-list').empty();
        $wrap.find('#vm-notif-panel').hide();
    });

    function teardown() {
        clearInterval(timer);
        $(window).off('resize.vehicle_monitoring', fit_height);
        if (window.__vm_notification_handler === on_notification) {
            frappe.realtime.off('wialon_notification', on_notification);
            window.__vm_notification_handler = null;
        }
    }
    $(wrapper).on('page:destroy', teardown);

    refresh();

    // ---------- Styles (scoped with .vm- prefix) ----------
    function inject_styles() {
        if (document.getElementById('vm-styles')) return;
        $('head').append(`<style id="vm-styles">
            .vm-wrap { position: relative; width: 100%; min-height: 420px; border: 1px solid var(--border-color, #d1d8dd); border-radius: 8px; overflow: hidden; }
            .vm-map { position: absolute; inset: 0; }
            .vm-controls { position: absolute; top: 12px; left: 56px; z-index: 1001; display: flex; align-items: center; gap: 8px; }
            .vm-search { width: 200px; padding: 6px 10px; font-size: 13px; color: #222; background: #fff; border: 1px solid #999; border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,.25); }
            .vm-btn { width: 32px; height: 32px; color: #222; background: #fff; border: none; border-radius: 6px; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.25); }
            .vm-btn:hover { background: #f1f1f1; }
            .vm-status { padding: 4px 8px; font-size: 11px; color: #222; background: rgba(255,255,255,.9); border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
            .vm-status:empty { display: none; }
            .vm-status-error { color: #b00020; }
            .vm-notif-panel { position: absolute; top: 12px; right: 12px; z-index: 1001; width: min(500px, calc(100% - 24px)); max-height: 400px; padding: 10px; overflow: hidden; color: #000; background: #fff; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,.3); font-size: 13px; }
            .vm-notif-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; padding: 4px 8px; background: #e0e0e0; }
            .vm-notif-close { cursor: pointer; font-size: 18px; font-weight: bold; }
            .vm-notif-list { max-height: 300px; overflow-y: auto; overflow-x: hidden; }
            .vm-notif-item { margin-bottom: 6px; padding: 6px 8px; background: rgba(173,216,230,.3); border-radius: 4px; }
            .truck-icon { background: transparent !important; border: none !important; }
            .vm-truck { display: flex; flex-direction: column; align-items: center; width: 70px; text-align: center; }
            .vm-truck-img { position: relative; width: 55px; height: 35px; }
            .vm-truck-body { position: absolute; left: 0; top: 0; width: 35px; height: 35px; }
            .vm-truck-arrow { position: absolute; left: 35px; top: 7px; width: 20px; height: 20px; transform-origin: center center; }
            .vm-truck-name { margin-top: 2px; font-size: 10px; font-weight: bold; color: #003366; white-space: nowrap; text-shadow: 0 0 3px #fff, 0 0 3px #fff; }
            .vm-highlight .vm-truck-img { border-radius: 50%; background: rgba(135,206,250,.6); box-shadow: 0 0 12px 4px grey; transform: scale(1.25); }
            .vm-popup { width: min(600px, 80vw); max-height: 500px; overflow-y: auto; font-size: 11px; line-height: 1.4; color: #333; }
            .vm-popup h4 { margin: 6px 0 4px; font-size: 12px; font-weight: bold; }
            .vm-muted { color: #666; margin-bottom: 4px; }
            .vm-stats { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 6px; }
            .vm-table-scroll { overflow-x: auto; max-height: 150px; }
            .vm-table { width: 100%; border-collapse: collapse; font-size: 10px; }
            .vm-table th, .vm-table td { border: 1px solid #ccc; padding: 3px 4px; vertical-align: middle; word-break: break-word; }
            .vm-table th { background: #f7f7f7; }
            .vm-center { text-align: center; } .vm-right { text-align: right; }
        </style>`);
    }
}
