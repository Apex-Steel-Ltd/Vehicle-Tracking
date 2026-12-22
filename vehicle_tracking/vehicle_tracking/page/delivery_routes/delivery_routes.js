frappe.pages['delivery-routes'].on_page_load = function (wrapper) {
    // Leaflet is pinned and loaded here so the page does not depend on its .html template.
    if (window.L) return dr_build_page(wrapper);
    frappe.require([
        'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
        'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
    ], () => dr_build_page(wrapper));
};

function dr_build_page(wrapper) {
    const METHOD = 'vehicle_tracking.vehicle_tracking.page.delivery_routes.delivery_routes.get_route';
    const esc = (v) => frappe.utils.escape_html(v == null ? '' : String(v));

    const page = frappe.ui.make_app_page({
        parent: wrapper,
        title: __('Delivery Route'),
        single_column: true
    });
    const $main = $(page.main);   // scope all lookups to this page (ids repeat across pages)
    $(frappe.render_template('delivery_routes', {})).appendTo(page.main);

    $main.find('#delivery-select-container').html(`
        <label><input type="radio" name="result-mode" value="trip" checked> ${__('Delivery Trip')}</label>
        <label><input type="radio" name="result-mode" value="delivery"> ${__('Delivery Note')}</label>
        <label><input type="radio" name="result-mode" value="vehicle"> ${__('Vehicle')}</label>
    `);

    let current = null;   // the map currently on screen: { map, stop }

    function clear_results() {
        if (current) {
            current.stop();
            current.map.remove();
            current = null;
        }
        $main.find('#trip-results-container').empty();
    }

    // Stop playback timers if this page is removed from the DOM.
    $(wrapper).on('page:destroy', clear_results);

    load_trip_mode();
    $main.find('input[name="result-mode"]').on('change', function () {
        clear_results();
        const mode = $(this).val();
        if (mode === 'trip') load_trip_mode();
        else if (mode === 'delivery') load_delivery_mode();
        else load_vehicle_mode();
    });

    // ---------- Input modes ----------
    function make_link(label, doctype, filters, onselect) {
        const $input = $main.find('#mode-input-container').empty().append('<div></div>').children().first();
        const control = frappe.ui.form.make_control({
            parent: $input,
            df: {
                fieldtype: 'Link',
                label: label,
                fieldname: doctype.toLowerCase().replace(/ /g, '_'),
                options: doctype,
                placeholder: __('Search {0}', [label]),
                get_query: () => ({ filters: filters }),
                onchange: function () {
                    clear_results();
                    const value = control.get_value();
                    if (value) onselect(value);
                }
            },
            render_input: true
        });
    }

    function load_trip_mode() {
        // In-Transit trips can be replayed up to "now"; completed ones up to their end time.
        make_link(__('Delivery Trip'), 'Delivery Trip',
            { docstatus: 1, custom_trip_status: ['in', ['In-Transit', 'Completed']] },
            (trip) => get_route({ trip: trip }));
    }

    function load_delivery_mode() {
        make_link(__('Delivery Note'), 'Delivery Note',
            { docstatus: 1, custom_delivery_status: 'Completed' },
            (delivery) => get_route({ delivery: delivery }));
    }

    function default_range() {
        const d = new Date();
        const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        return { from: `${day}T00:00`, to: `${day}T23:59` };
    }

    function load_vehicle_mode() {
        const range = default_range();
        $main.find('#mode-input-container').html(`
            <label class="control-label">${__('Vehicle')}</label>
            <select id="vehicle-select" class="form-control"><option value="">${__('Select Vehicle')}</option></select>
            <label class="control-label">${__('From')}</label>
            <input type="datetime-local" id="start-dt" class="form-control" value="${range.from}">
            <label class="control-label">${__('To')}</label>
            <input type="datetime-local" id="end-dt" class="form-control" value="${range.to}">
            <button class="btn btn-primary btn-sm" id="vehicle-submit">${__('Get Route')}</button>
        `);

        frappe.call({
            method: 'frappe.client.get_list',
            args: { doctype: 'Vehicle', fields: ['name'], limit_page_length: 0 },
            callback: function (r) {
                (r.message || []).forEach(v => {
                    $main.find('#vehicle-select').append(`<option value="${esc(v.name)}">${esc(v.name)}</option>`);
                });
            }
        });

        $main.find('#vehicle-submit').on('click', function () {
            const vehicle = $main.find('#vehicle-select').val();
            // Send exact Unix seconds: the browser knows the user's timezone, the server does not.
            const start = Math.floor(new Date($main.find('#start-dt').val()).getTime() / 1000);
            const end = Math.floor(new Date($main.find('#end-dt').val()).getTime() / 1000);

            if (!vehicle || isNaN(start) || isNaN(end)) {
                frappe.msgprint(__('Please select a vehicle, a start and an end date/time'));
                return;
            }
            if (start >= end) {
                frappe.msgprint(__('The start time must be before the end time'));
                return;
            }
            clear_results();
            get_route({ vehicle: vehicle, start: start, end: end });
        });
    }

    // ---------- Data ----------
    function get_route(args) {
        $main.find('#trip-results-container').html(`<p class="text-muted">${__('Loading route...')}</p>`);
        frappe.call({
            method: METHOD,
            args: args,
            callback: function (r) {
                const msg = r.message;
                if (!Array.isArray(msg) || !msg[0] || !msg[0].length) {
                    $main.find('#trip-results-container').html(`<p class="text-muted">${__('No Route Available')}</p>`);
                    return;
                }
                render_route(msg[0], msg[1], msg[2], msg[3] || []);
            },
            error: () => $main.find('#trip-results-container').empty()
        });
    }

    // ---------- Map + playback ----------
    function popup_html(vehicleName, driver, deliveries) {
        if (!vehicleName) return '';
        let html = `<div style="font-size:12px; line-height:1.5; width:260px;">
            <h4 style="margin:0 0 6px; font-size:12px;">${esc(vehicleName)}</h4>
            <h4 style="margin:0 0 6px; font-size:12px;">${__('Driver Details')}</h4>
            <div style="margin-bottom:6px;"><i class="fa fa-user-circle"></i> ${esc(driver && driver[0])}<br>${esc(driver && driver[1])}</div>`;
        if (deliveries && deliveries.length) {
            const th = 'padding:4px 6px; border:1px solid #ddd; background:#f2f2f2; text-align:left;';
            const td = 'padding:4px 6px; border:1px solid #ddd;';
            html += `<h4 style="margin:0 0 6px; font-size:12px;">${__('Delivery Details')}</h4>
                <table style="width:100%; border-collapse:collapse;">
                    <thead><tr><th style="${th}">${__('Delivery ID')}</th><th style="${th}">${__('Customer Name')}</th><th style="${th}">${__('Customer Number')}</th></tr></thead>
                    <tbody>${deliveries.map(d => `<tr><td style="${td}">${esc(d[0])}</td><td style="${td}">${esc(d[1])}</td><td style="${td}">${esc(d[2])}</td></tr>`).join('')}</tbody>
                </table>`;
        }
        return html + '</div>';
    }

    function render_route(points, vehicleName, driver, deliveries) {
        $main.find('#trip-results-container').html(`
            <div class="vt-summary">${esc(vehicleName)} &middot; ${points.length} ${__('GPS points')}</div>
            <div id="trip-map"></div>
        `);

        const map = L.map($main.find('#trip-map')[0]);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap contributors'
        }).addTo(map);

        const latlngs = points.map(p => [p[0], p[1]]);
        const line = L.polyline(latlngs, { color: 'blue', weight: 3, opacity: 0.8 }).addTo(map);
        map.fitBounds(line.getBounds(), { padding: [30, 30] });

        L.circleMarker(latlngs[0], { radius: 7, color: '#fff', weight: 2, fillColor: '#28a745', fillOpacity: 1 })
            .addTo(map).bindTooltip(__('Start'));
        L.circleMarker(latlngs[latlngs.length - 1], { radius: 7, color: '#fff', weight: 2, fillColor: '#dc3545', fillOpacity: 1 })
            .addTo(map).bindTooltip(__('End'));

        const marker = L.marker(latlngs[0]).addTo(map);
        const popup = popup_html(vehicleName, driver, deliveries);
        if (popup) marker.bindPopup(popup).openPopup();

        // Playback state. A long route is played in strides so that a whole route
        // takes about a minute at 1x, however many GPS points it has.
        const last = latlngs.length - 1;
        const stride = Math.max(1, Math.ceil(latlngs.length / 600));
        let index = 0;
        let factor = 1;
        let timer = null;
        let slider, playBtn, label;

        function show(i) {
            index = Math.min(Math.max(i, 0), last);
            marker.setLatLng(latlngs[index]);
            if (slider) slider.value = index;
            if (label) label.textContent = `${index + 1} / ${latlngs.length}`;
        }
        function stop() {
            if (timer) clearInterval(timer);
            timer = null;
            if (playBtn) playBtn.innerHTML = '&#9654;';
        }
        function play() {
            if (index >= last) show(0);                       // replay from the start
            playBtn.innerHTML = '&#9208;';
            timer = setInterval(function () {
                show(index + stride);
                if (index >= last) stop();
            }, 100 / factor);
        }
        function toggle() { timer ? stop() : play(); }

        const Player = L.Control.extend({
            options: { position: 'topright' },
            onAdd: function () {
                const box = L.DomUtil.create('div', 'leaflet-bar leaflet-control');
                box.style.cssText = 'background:#fff; padding:8px; width:300px; font-size:13px; box-shadow:0 2px 6px rgba(0,0,0,.3);';
                box.innerHTML = `
                    <div style="display:flex; justify-content:space-between; margin-bottom:5px;">
                        <b>${__('Playback')}</b><span class="vt-pos" style="color:#666;"></span>
                    </div>
                    <input type="range" class="vt-slider" min="0" max="${last}" value="0" style="width:100%; margin-bottom:5px;">
                    <div style="display:flex; justify-content:space-between; align-items:center;">
                        <button type="button" class="vt-back" title="${__('Step back')}">&#9198;</button>
                        <button type="button" class="vt-play" title="${__('Play / pause')}">&#9654;</button>
                        <button type="button" class="vt-fwd" title="${__('Step forward')}">&#9197;</button>
                        <select class="vt-speed">
                            <option value="1">1x</option><option value="2">2x</option>
                            <option value="5">5x</option><option value="10">10x</option>
                        </select>
                    </div>`;
                slider = box.querySelector('.vt-slider');
                playBtn = box.querySelector('.vt-play');
                label = box.querySelector('.vt-pos');

                L.DomEvent.disableClickPropagation(box);
                L.DomEvent.disableScrollPropagation(box);
                L.DomEvent.on(slider, 'input', () => show(parseInt(slider.value, 10)));
                L.DomEvent.on(playBtn, 'click', toggle);
                L.DomEvent.on(box.querySelector('.vt-back'), 'click', () => show(index - 1));
                L.DomEvent.on(box.querySelector('.vt-fwd'), 'click', () => show(index + 1));
                L.DomEvent.on(box.querySelector('.vt-speed'), 'change', function () {
                    factor = parseInt(this.value, 10);
                    if (timer) { stop(); play(); }            // apply the new speed immediately
                });
                return box;
            }
        });
        map.addControl(new Player());
        show(0);

        current = { map: map, stop: stop };
    }
}
