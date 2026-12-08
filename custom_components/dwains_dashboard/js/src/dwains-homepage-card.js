import { moreInfo } from "./card-tools-compat";
import { popUp } from "./dwains-popup";
import { mdiDotsVertical, mdiCog } from "@mdi/js";
import { css, html, LitElement } from 'lit';
import Cookies from 'js-cookie'
import {
  WEATHER_ICONS,
  STATES_OFF,
  UNAVAILABLE_STATES,
  SENSOR_DOMAINS,
  ALERT_DOMAINS,
  COVER_DOMAINS,
  TOGGLE_DOMAINS,
  CLIMATE_DOMAINS,
  OTHER_DOMAINS,
  DEVICE_CLASSES,
  DOMAIN_STATE_ICONS,
  ALARM_ICONS,
 } from './variables'
import { computeDomain} from './frontend-helpers';
import Sortable from 'sortablejs/modular/sortable.complete.esm.js';
import translateEngine from './translate-engine';
import { createCardElementSafe, resolveEntityName } from './helpers';
import {
  subtleDetailViewStyles,
  subtleHomepageStyles,
} from './styles/dwains-subtle-style';
const { EventSubscriptionOwner } = require('./event-subscription-owner');
const {
  averageEntityStates,
  countActiveEntities,
  groupEntityStatesByDomain,
  isEntityHiddenInArea,
  localizedClimateState,
} = require('./entity-aggregation');
const { TimerOwner } = require('./timer-owner');
const { PopupOpenScheduler } = require('./popup-open-scheduler');
const { ReloadableLoadOwner } = require('./reloadable-load-owner');
const { hassConnectionIdentity, hasHassConnectionChanged } = require('./hass-connection');
const { websocketReadStore } = require('./websocket-read-store');
const { loadDashboardRegistrySnapshot } = require('./dashboard-registry-snapshot');
const { resolveHass } = require('./hass-provider');
const { loadCardHelpers } = require('./card-helpers-loader');
const { closeParentDropdown } = require('./dropdown-controller');
const { defineDwainsElement } = require('./custom-element-registration');
const { attachDeferredCard } = require('./deferred-card');
const {
  entityRecoveryActions,
  entitySettingsFromConfiguration,
} = require('./entity-settings-config');
const {
  createHomepageCardElement,
  propagateHomepageHass,
} = require('./homepage-card-runtime');
const {
  areaBinarySensorDeviceClasses,
  areaBinarySensorEntities,
  areaSensorDeviceClasses,
  groupingMode,
  readBooleanCookie,
  resolveGroupingPreference,
} = require('./homepage-preferences');
const {
  collectAreaBinarySensorValues,
  entityBelongsToArea,
  summaryTranslationKey,
} = require('./area-binary-sensors');

function getDwainsHass() {
  return resolveHass();
}

	  class HomepageCard extends LitElement {
    static get properties() {
      return {
        data: {},
        favorites: {},
        favoriteEditMode: {},
        selectedArea: {},
        areaEditMode: {},
        areaViewEditMode: {},
        areaViewDisplayGrouped: {},
        areaDisplayGrouped: {},
      };
    }

    constructor() {
      super();
      this._subscriptions = new EventSubscriptionOwner();
      this._timers = new TimerOwner();
      this._popupOpens = new PopupOpenScheduler(this._timers);
      this._loads = new ReloadableLoadOwner((context) => this._loadConfiguration(context));
      this._startedHass = undefined;
    }

	    async loadHelpers() {
	      return loadCardHelpers();
	    }

    _entityDisplayName(entityId, entityRegistryEntry) {
      const entityEntry = entityRegistryEntry || this.entitiesById?.get(entityId);
      const deviceEntry = entityEntry?.device_id
        ? this.devicesById?.get(entityEntry.device_id)
        : undefined;
      return resolveEntityName(
        this._hass,
        this.configuration,
        entityId,
        entityEntry,
        deviceEntry,
      );
    }

    /**
     * @param {any} hass
     */
    set hass(hass) {
      const connectionChanged = hasHassConnectionChanged(this._hass, hass);
      this._hass = hass;
      propagateHomepageHass(this, hass);
      if(this.startedUp){
        this._update_hass(hass);
      }
      if (connectionChanged && this.isConnected) {
        this._subscriptions.disconnect();
        this._subscriptions.connect();
      }
      void this._startIfReady(connectionChanged);
    }

	    _update_hass(hass){
	      this._hass = hass;
	      propagateHomepageHass(this, hass);

	      //console.log('set hass runned');
	      if(this.data == null || this.data.length === 0) return;

      //Only update the cards for the opened area page.
	      this.data.forEach((data) => {
	        if(data.area.area_id == this.selectedArea){
	          data.cards.forEach((item) => {
	            if(item.card) item.card.hass = hass;
	          });
	          data.customCardsTop.forEach((item) => {
	            if(item.card) item.card.hass = hass;
	          });
	          data.customCardsBottom.forEach((item) => {
	            if(item.card) item.card.hass = hass;
	          });
	        }
	      });

	      if(this.favorites.length != 0){
	        this.favorites.forEach((item) => {
	          if(item.card) item.card.hass = hass;
	        })
	      }
	      if(this.badgesCard) this.badgesCard.hass = hass;

	      if(this.timeout) {
	        this._pendingHassUpdate = true;
	        return;
	      }
	      this.timeout = true;
	      this._pendingHassUpdate = false;
	      const delay = this.areaEditMode || this.favoriteEditMode || this.areaViewEditMode
	        ? 1000
	        : 100;
	      const timer = this._timers.schedule('hass-update-throttle', () => {
	        this.timeout = false;
	        if(this._pendingHassUpdate){
	          this._pendingHassUpdate = false;
	          this.requestUpdate();
	        }
	      }, delay);
	      if(timer === undefined){
	        this.timeout = false;
	        this._pendingHassUpdate = false;
	      }
	      this.requestUpdate();

	    }

    async setConfig(config) {
      this.startedUp = false;
      this.timeout = false;
      this._pendingHassUpdate = false;

	      if (!this._hass) this._hass = getDwainsHass();

      this.selectedArea = window.location.hash.substring(1);
      this.areaEditMode = false;
      this.favoriteEditMode = false;
      this.areaViewEditMode = false;
      this.areaViewDisplayGrouped = this._areaViewDisplayGroupedFromClient();
      this.areaDisplayGrouped = this._areaDisplayGroupedFromClient();

      this._config = config;

      this._cardHelpersReady = this.loadHelpers();
      this.cardHelpers = await this._cardHelpersReady;
      await this._startIfReady();
    }

    _areaViewDisplayGroupedFromClient(){
      return readBooleanCookie(Cookies, 'dwains_dashboard_areaViewDisplayGrouped');
    }

    _areaViewGroupingMode(){
      return groupingMode(this.configuration, 'area_view_grouping_mode');
    }

    _areaViewDisplayGroupedFromPreference(){
      return resolveGroupingPreference(
        this.configuration,
        'area_view_grouping_mode',
        this._areaViewDisplayGroupedFromClient(),
      );
    }

    _applyAreaViewGroupingPreference(){
      this.areaViewDisplayGrouped = this._areaViewDisplayGroupedFromPreference();
    }

    _areaDisplayGroupedFromClient(){
      return readBooleanCookie(Cookies, 'dwains_dashboard_areaDisplayGrouped');
    }

    _areaFloorGroupingMode(){
      return groupingMode(this.configuration, 'area_floor_grouping_mode');
    }

    _areaDisplayGroupedFromPreference(){
      return resolveGroupingPreference(
        this.configuration,
        'area_floor_grouping_mode',
        this._areaDisplayGroupedFromClient(),
      );
    }

    _applyAreaDisplayGroupingPreference(){
      this.areaDisplayGrouped = this._areaDisplayGroupedFromPreference();
    }

	    async connectedCallback(){
	      super.connectedCallback();
	      this._subscriptions.connect();
	      this._timers.connect();

	      await this._startIfReady();
	    }

    async _startIfReady(reload = false) {
      const connection = hassConnectionIdentity(this._hass);
      if (!this.isConnected || !this._hass || !this._config || this._startedHass === connection) return;
      const hass = this._hass;
      this._startedHass = connection;
      try {
        if(this._cardHelpersReady){
          this.cardHelpers = await this._cardHelpersReady;
        }
        if (reload) await this._reloadCard();
        else await this._loadData();
        if (this.isConnected && hassConnectionIdentity(this._hass) === connection && this._startedHass === connection) {
          await this._subscribeReload();
          this._scheduleIconRepoke();
        }
      } catch (error) {
        if (this._startedHass === connection) this._startedHass = undefined;
        console.error('Error starting homepage card:', error);
      }
    }

	    disconnectedCallback(){
	      super.disconnectedCallback();
          this._destroyRoomSortables();
	      this._subscriptions.disconnect();
	      this._timers.disconnect();
	      this._startedHass = undefined;
	      this._loads.invalidate();
	      this.timeout = false;
	      this._pendingHassUpdate = false;
	      this.__iconRepokeScheduled = false;
	      if(this.__masonryRO){
	        this.__masonryRO.disconnect();
	        this.__masonryRO = undefined;
	      }
	      if(this.__masonryRaf){
	        cancelAnimationFrame(this.__masonryRaf);
	        this.__masonryRaf = 0;
	      }
	    }

	    _subscribeReload(){
	      return this._subscriptions.subscribeEvent(
	        'homepage',
	        this._hass,
	        "dwains_dashboard_homepage_card_reload",
	        () => {
	          websocketReadStore.invalidate(this._hass);
	          this._reloadCard().catch((error) => {
	            console.error('Error reloading homepage card:', error);
	          });
	        },
	      );
	    }

	    updated(){
	      this._scheduleIconRepoke();
	      this._layoutMasonry();
          this._syncRoomSortables();
	    }

	    _repokeIcons(){
	      try {
	        if(!this.shadowRoot) return;
	        this.shadowRoot.querySelectorAll(".area-button ha-icon").forEach((iconEl) => {
	          const icon = iconEl.icon;
	          if(!icon || icon.indexOf(":") < 1) return;
	          const root = iconEl.shadowRoot;
	          const svgIcon = root && root.querySelector("ha-svg-icon");
	          if(svgIcon && svgIcon.path) return;
	          const path = root && root.querySelector("svg path");
	          if(path && (path.getAttribute("d") || "").length) return;
	          iconEl.icon = "";
	          iconEl.icon = icon;
	        });
	      } catch (error) {
	        console.error("Failed to repoke homepage icons", error);
	      }
	    }

	    _scheduleIconRepoke(){
	      if(this.__iconRepokeScheduled) return;
	      this.__iconRepokeScheduled = true;
	      const delays = [60, 300, 900, 2000, 4000, 8000, 12000];
	      const timers = delays.map((delay, index) => this._timers.schedule(`icon-repoke-${index}`, () => {
	        if(index === delays.length - 1){
	          this.__iconRepokeScheduled = false;
	        }
	        this._repokeIcons();
	      }, delay));
	      if(timers.every((timer) => timer === undefined)) {
	        this.__iconRepokeScheduled = false;
	      }
	    }

	    _layoutMasonry(){
	      try {
	        if(!this.shadowRoot) return;
	        const grids = this.shadowRoot.querySelectorAll(this.areaViewEditMode ? ".dd-masonry, .area-view-entity-sortable" : ".dd-masonry");
	        if(!grids.length) return;
	        if(!this.__masonryRO && "ResizeObserver" in window){
	          this.__masonryRO = new ResizeObserver(() => {
	            if(this.__masonryRaf) return;
	            this.__masonryRaf = requestAnimationFrame(() => {
	              this.__masonryRaf = 0;
	              this._applyMasonrySpans();
	            });
	          });
	        }
	        grids.forEach((grid) => {
	          Array.from(grid.children).forEach((item) => {
	            try {
	              if(this.__masonryRO) this.__masonryRO.observe(item);
	            } catch (error) {
	              console.error("Failed to observe a homepage masonry item", error);
	            }
	          });
	        });
	        this._applyMasonrySpans();
	      } catch (error) {
	        console.error("Failed to update homepage masonry observers", error);
	      }
	    }

	    _currentMasonryRowSpan(item){
	      const width = window.innerWidth || 0;
	      const classes = Array.from(item.classList || []);
	      let rowSpanClass;
	      if(width >= 1536){
	        rowSpanClass = classes.find((className) => className.startsWith("xl-row-span-"));
	      } else if(width >= 1024){
	        rowSpanClass = classes.find((className) => className.startsWith("lg-row-span-"));
	      } else {
	        rowSpanClass = classes.find((className) => className.startsWith("row-span-"));
	      }
	      const rowSpan = rowSpanClass ? Number(rowSpanClass.split("-").pop()) : 1;
	      return Number.isFinite(rowSpan) && rowSpan > 0 ? rowSpan : 1;
	    }

	    _applyMasonrySpans(){
	      try {
	        if(!this.shadowRoot) return;
	        const edit = this.areaViewEditMode || this.favoriteEditMode;
	        this.shadowRoot.querySelectorAll(edit ? ".dd-masonry, .area-view-entity-sortable" : ".dd-masonry").forEach((grid) => {
	          if(edit){
	            grid.style.gridAutoRows = "auto";
	            grid.style.alignItems = "stretch";
	            grid.style.rowGap = "1rem";
	            Array.from(grid.children).forEach((item) => item.style.gridRowEnd = "");
	          } else {
	            grid.style.gridAutoRows = "";
	            grid.style.alignItems = "";
	            grid.style.rowGap = "";
	            Array.from(grid.children).forEach((item) => {
	              const manualRowSpan = this._currentMasonryRowSpan(item);
	              if(manualRowSpan > 1){
	                item.style.gridRowEnd = "";
	                return;
	              }
	              const height = item.getBoundingClientRect().height;
	              if(height > 0) item.style.gridRowEnd = "span " + (Math.ceil(height) + 16);
	            });
	          }
	        });
	      } catch (error) {
	        console.error("Failed to apply homepage masonry spans", error);
	      }
	    }

    async _reloadCard(){
      await this._loads.reload();
      this.requestUpdate();
    }

    _loadData(){
      return this._loads.load();
    }

    async _loadConfiguration({ isCurrent = () => true } = {}){
      this.startedUp = false;

      const snapshot = await loadDashboardRegistrySnapshot(
        this._hass,
        { includeFloors: true },
      );
      if (!isCurrent()) return;
      Object.assign(this, snapshot);

      this._applyAreaViewGroupingPreference();
      this._applyAreaDisplayGroupingPreference();

      const data = [];
      const disabledAreas = [];
      const favorites = [];

      if(this.areas == null || this.areas.length === 0
      || this.devices == null || this.devices.length === 0
      || this.entities == null || this.entities.length === 0
      || this.configuration == null || this.configuration.length === 0
      ){
      } else {
        const [notificationCard, badgesCard] = await Promise.all([
          this.createCardElement2({
            type: "custom:dwains-notification-card",
            hass: this._hass,
          }),
          this.createCardElement2({
            type: "custom:dwains-house-information-card",
            hass: this._hass,
          }),
        ]);
        if (!isCurrent()) return;
        this.notificationCard = notificationCard;
        this.badgesCard = badgesCard;


        //Favorites load part
        if(this.configuration['entities']){
          const favoritesEntities = [];
          await Promise.all(Object.entries(this.configuration['entities']).map(async ([entity,v]) => {
            if(v['favorite']){
              const domain = computeDomain(entity);
              const hideEntity = this.configuration['entities'][entity] ? (this.configuration['entities'][entity]['hidden'] ? true : false) : false;
              const excludeEntity = this.configuration['entities'][entity] ? (this.configuration['entities'][entity]['excluded'] ? true : false) : false;
              const configuredFriendlyName = this.configuration['entities'][entity] ? this.configuration['entities'][entity]['friendly_name'] : "";
              const friendlyName = this._entityDisplayName(entity);
              const customCard = this.configuration['entities'][entity] && this.configuration['entities'][entity]['custom_card'] ? this.configuration['entities'][entity]['custom_card'] : false;
              const customPopup = this.configuration['entities'][entity] && this.configuration['entities'][entity]['custom_popup'] ? this.configuration['entities'][entity]['custom_popup'] : false;
              const isFavorite = this.configuration['entities'][entity] && this.configuration['entities'][entity]['favorite'] ? this.configuration['entities'][entity]['favorite'] : false;

              let cardConfig = {};
              let rowSpan = "1";
              let colSpan = "1";
              let rowSpanLg = "1";
              let colSpanLg = "1";
              let rowSpanXl = "1";
              let colSpanXl = "1";
              if(customCard && this.configuration['entity_cards'] && this.configuration['entity_cards'][entity]){
                //If entity has a custom card set by user
                cardConfig = {input_name: friendlyName, input_entity: entity,...this.configuration['entity_cards'][entity]};
              } else if(this.configuration['devices_card'][domain]){
                //If domain has a custom card set by user
                cardConfig = {input_name: friendlyName, input_entity: entity,...this.configuration['devices_card'][domain]};
	              } else if (domain === 'sensor' && this._hass && this._hass.states[entity].attributes.unit_of_measurement
	              && !this.configuration['homepage_header']['disable_sensor_graph']) {
	                cardConfig = {
	                  graph: "line",
	                  type: "sensor",
	                  hours_to_show: 24,
	                  detail: 1,
	                  entity: entity,
	                  ...(friendlyName ? { name: friendlyName } : {})
	                };
	              } else {
                switch(domain) {
	                  default:
                    // cardConfig = {
                    //   type: "custom:dwains-button-card",
                    //   friendly_name: friendlyName
                    // };
	                    cardConfig = friendlyName ? {
	                      type: "tile",
	                      name: friendlyName,
	                    } : {
	                      type: "tile",
	                    }
	                    break;
	                  case "camera":
	                    cardConfig = {
	                      type: "picture-entity",
	                      camera_view: "auto"
	                    };
                    rowSpan = "2";
                    colSpan = "2";
                    rowSpanLg = "2";
                    colSpanLg = "2";
                    rowSpanXl = "2";
                    colSpanXl = "2";
                    break;
                  case "climate":
                    // cardConfig = {
                    //   type: "custom:dwains-thermostat-card",
                    //   friendly_name: friendlyName
                    // };
	                    cardConfig = friendlyName ? {
	                      type: "thermostat",
	                      name: friendlyName,
	                      features: [
                        {
                          type: "climate-fan-modes",
                          fan_modes: ["quiet","low","medium","high"],
                        },
                        {
                          type: "climate-hvac-modes",
                          hvac_modes: ["heat_cool","heat","dry","fan_only","cool","off"]
	                        }
	                      ]
	                    } : {
	                      type: "thermostat",
	                      features: [
	                        {
	                          type: "climate-fan-modes",
	                          fan_modes: ["quiet","low","medium","high"],
	                        },
	                        {
	                          type: "climate-hvac-modes",
	                          hvac_modes: ["heat_cool","heat","dry","fan_only","cool","off"]
	                        }
	                      ]
	                    }
	                    break;
                  case "cover":
                    // cardConfig = {
                    //   type: "custom:dwains-cover-card",
                    //   friendly_name: friendlyName
                    // };
	                    cardConfig = friendlyName ? {
	                      type: "tile",
	                      name: friendlyName,
	                      features: [
                        {
                          type: "cover-open-close"
                        },
                        {
                          type: "cover-position"
	                        }
	                      ]
	                    } : {
	                      type: "tile",
	                      features: [
	                        {
	                          type: "cover-open-close"
	                        },
	                        {
	                          type: "cover-position"
	                        }
	                      ]
	                    }
	                    break;
                  case "light":
                    // cardConfig = {
                    //   type: "custom:dwains-light-card",
                    //   friendly_name: friendlyName
                    // };
	                    cardConfig = friendlyName ? {
	                      type: "tile",
	                      name: friendlyName,
	                      features: [
                        {
                          type: "light-brightness",
	                        }
	                      ]
	                    } : {
	                      type: "tile",
	                      features: [
	                        {
	                          type: "light-brightness",
	                        }
	                      ]
	                    };
	                    break;
                }

                cardConfig = {entity: entity,...cardConfig};
              }

              if(this.configuration['entities'][entity] && this.configuration['entities'][entity]['row_span']){
                rowSpan = this.configuration['entities'][entity]['row_span'];
              }
              if(this.configuration['entities'][entity] && this.configuration['entities'][entity]['col_span']){
                colSpan = this.configuration['entities'][entity]['col_span'];
              }
              if(this.configuration['entities'][entity] && this.configuration['entities'][entity]['row_span_lg']){
                rowSpanLg = this.configuration['entities'][entity]['row_span_lg'];
              }
              if(this.configuration['entities'][entity] && this.configuration['entities'][entity]['col_span_lg']){
                colSpanLg = this.configuration['entities'][entity]['col_span_lg'];
              }
              if(this.configuration['entities'][entity] && this.configuration['entities'][entity]['row_span_xl']){
                rowSpanXl = this.configuration['entities'][entity]['row_span_xl'];
              }
              if(this.configuration['entities'][entity] && this.configuration['entities'][entity]['col_span_xl']){
                colSpanXl = this.configuration['entities'][entity]['col_span_xl'];
              }

	              favoritesEntities.push(attachDeferredCard({
                domain: domain,
                entity: entity,
                rowSpan: rowSpan,
                colSpan: colSpan,
                rowSpanLg: rowSpanLg,
                colSpanLg: colSpanLg,
                rowSpanXl: rowSpanXl,
                colSpanXl: colSpanXl,
                friendlyName: configuredFriendlyName,
                hideEntity: hideEntity,
                excludeEntity: excludeEntity,
                customCard: customCard,
                customPopup: customPopup,
                isFavorite: isFavorite,
                favorite_sort_order: (this.configuration['entities'][entity] && this.configuration['entities'][entity]['favorite_sort_order'] ? this.configuration['entities'][entity]['favorite_sort_order']: 99),
              }, () => this.createCardElement2(cardConfig)));
            }
          }));

          this.favorites = favoritesEntities;
        }

        for(const area of this.areas){
          if(this.configuration['areas'][area.area_id] && this.configuration['areas'][area.area_id]['disabled']){
            disabledAreas.push(area);
          } else {
            // //Check if selectedArea is empty (no hash and this is first area to loop throug so set it)
            // if(this.selectedArea.length === 0){
            //   this.selectedArea = area.area_id;
            // }

            const areaEntities = new Set();
            const areaCardsByDomain = [];
            const areaEntitiesNoState = [];
            const areaEntitiesHidden = [];
            const areaEntitiesDisabled = [];
            const areaCustomCardsTop = [];
            const areaCustomCardsBottom = [];

            for (const entity of this.entitiesByAreaId.get(area.area_id) || []) {
                if(entity.hidden_by){
                  continue;
                }
                const entityConfig = this.configuration['entities']?.[entity.entity_id];
                if (isEntityHiddenInArea(entityConfig)) {
                  areaEntitiesHidden.push(entity.entity_id);
                  // Only hide the room content card; retain its room overview status.
                  if (!entityConfig?.disabled && !entityConfig?.excluded && this._hass.states[entity.entity_id]) {
                    areaEntities.add(entity.entity_id);
                  }
                  continue;
                }
                const disableEntity = this.configuration['entities'][entity.entity_id] ? (this.configuration['entities'][entity.entity_id]['disabled'] ? true : false) : false;
                if(disableEntity){
                  areaEntitiesDisabled.push(entity.entity_id);
                  continue;
                }
                const domain = entity.entity_id.slice(0, entity.entity_id.indexOf("."));
                const stateObj = this._hass.states[entity.entity_id];

                if (stateObj) {
                  const hideEntity = this.configuration['entities'][entity.entity_id] ? (this.configuration['entities'][entity.entity_id]['hidden'] ? true : false) : false;
                  const excludeEntity = this.configuration['entities'][entity.entity_id] ? (this.configuration['entities'][entity.entity_id]['excluded'] ? true : false) : false;
                  const configuredFriendlyName = this.configuration['entities'][entity.entity_id] ? this.configuration['entities'][entity.entity_id]['friendly_name'] : "";
                  const friendlyName = this._entityDisplayName(entity.entity_id, entity);
                  const customCard = this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['custom_card'] ? this.configuration['entities'][entity.entity_id]['custom_card'] : false;
                  const customPopup = this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['custom_popup'] ? this.configuration['entities'][entity.entity_id]['custom_popup'] : false;
                  const isFavorite = this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['favorite'] ? this.configuration['entities'][entity.entity_id]['favorite'] : false;

                  if(hideEntity){
                    areaEntitiesHidden.push(entity.entity_id);

                    //Also add the entity to the normal area entities because a hidden entity is still used in area button (states)
                    areaEntities.add(entity.entity_id);
                  } else {
                    let cardConfig = {};
                    let rowSpan = "1";
                    let colSpan = "1";
                    let rowSpanLg = "1";
                    let colSpanLg = "1";
                    let rowSpanXl = "1";
                    let colSpanXl = "1";
                    if(customCard && this.configuration['entity_cards'] && this.configuration['entity_cards'][entity.entity_id]){
                      //If entity has a custom card set by user
                      cardConfig = {input_name: friendlyName,input_entity: entity.entity_id,...this.configuration['entity_cards'][entity.entity_id]};
                    } else if(this.configuration['devices_card'][domain]){
                      //If domain has a custom card set by user
                      cardConfig = {input_name: friendlyName,input_entity: entity.entity_id,...this.configuration['devices_card'][domain]};
	                    } else if (domain === 'sensor' && this._hass && this._hass.states[entity.entity_id].attributes.unit_of_measurement
	                    && !this.configuration['homepage_header']['disable_sensor_graph']) {
	                      cardConfig = {
	                        graph: "line",
	                        type: "sensor",
	                        hours_to_show: 24,
	                        detail: 1,
	                        entity: entity.entity_id,
	                        ...(friendlyName ? { name: friendlyName } : {})
	                      };
	                    } else {
                      switch(domain) {
	                        default:
                          // cardConfig = {
                          //   type: "custom:dwains-button-card",
                          //   friendly_name: friendlyName
                          // };
	                          cardConfig = friendlyName ? {
	                            type: "tile",
	                            name: friendlyName,
	                          } : {
	                            type: "tile",
	                          }
	                          break;
	                        case "camera":
	                          cardConfig = {
	                            type: "picture-entity",
	                            camera_view: "auto"
	                          };
                          rowSpan = "2";
                          colSpan = "2";
                          rowSpanLg = "2";
                          colSpanLg = "2";
                          rowSpanXl = "2";
                          colSpanXl = "2";
                          break;
                        case "climate":
                          // cardConfig = {
                          //   type: "custom:dwains-thermostat-card",
                          //   friendly_name: friendlyName
                          // };
	                          cardConfig = friendlyName ? {
	                            type: "thermostat",
	                            name: friendlyName,
	                            features: [
                              {
                                type: "climate-fan-modes",
                                fan_modes: ["quiet","low","medium","high"],
                              },
                              {
                                type: "climate-hvac-modes",
                                hvac_modes: ["heat_cool","heat","dry","fan_only","cool","off"]
	                              }
	                            ]
	                          } : {
	                            type: "thermostat",
	                            features: [
	                              {
	                                type: "climate-fan-modes",
	                                fan_modes: ["quiet","low","medium","high"],
	                              },
	                              {
	                                type: "climate-hvac-modes",
	                                hvac_modes: ["heat_cool","heat","dry","fan_only","cool","off"]
	                              }
	                            ]
	                          }
	                          break;
                        case "cover":
                          // cardConfig = {
                          //   type: "custom:dwains-cover-card",
                          //   friendly_name: friendlyName
                          // };
	                          cardConfig = friendlyName ? {
	                            type: "tile",
	                            name: friendlyName,
	                            features: [
                              {
                                type: "cover-open-close"
                              },
                              {
                                type: "cover-position"
	                              }
	                            ]
	                          } : {
	                            type: "tile",
	                            features: [
	                              {
	                                type: "cover-open-close"
	                              },
	                              {
	                                type: "cover-position"
	                              }
	                            ]
	                          }
	                          break;
                        case "light":
                          // cardConfig = {
                          //   type: "custom:dwains-light-card",
                          //   friendly_name: friendlyName
                          // };
	                          cardConfig = friendlyName ? {
	                            type: "tile",
	                            name: friendlyName,
	                            features: [
                              {
                                type: "light-brightness",
	                              }
	                            ]
	                          } : {
	                            type: "tile",
	                            features: [
	                              {
	                                type: "light-brightness",
	                              }
	                            ]
	                          };
	                          break;
                      }

                      cardConfig = {entity: entity.entity_id,...cardConfig};
                    }

                    if(this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['row_span']){
                      rowSpan = this.configuration['entities'][entity.entity_id]['row_span'];
                    }
                    if(this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['col_span']){
                      colSpan = this.configuration['entities'][entity.entity_id]['col_span'];
                    }
                    if(this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['row_span_lg']){
                      rowSpanLg = this.configuration['entities'][entity.entity_id]['row_span_lg'];
                    }
                    if(this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['col_span_lg']){
                      colSpanLg = this.configuration['entities'][entity.entity_id]['col_span_lg'];
                    }
                    if(this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['row_span_xl']){
                      rowSpanXl = this.configuration['entities'][entity.entity_id]['row_span_xl'];
                    }
                    if(this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['col_span_xl']){
                      colSpanXl = this.configuration['entities'][entity.entity_id]['col_span_xl'];
                    }


                    areaCardsByDomain.push(attachDeferredCard({
                      domain: domain,
                      entity: entity.entity_id,
                      rowSpan: rowSpan,
                      colSpan: colSpan,
                      rowSpanLg: rowSpanLg,
                      colSpanLg: colSpanLg,
                      rowSpanXl: rowSpanXl,
                      colSpanXl: colSpanXl,
                      friendlyName: configuredFriendlyName,
                      hideEntity: hideEntity,
                      excludeEntity: excludeEntity,
                      customCard: customCard,
                      customPopup: customPopup,
                      isFavorite: isFavorite,
                      sort_order: (this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['sort_order'] ? this.configuration['entities'][entity.entity_id]['sort_order']: 99),
                      grouped_sort_order: (this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['grouped_sort_order'] ? this.configuration['entities'][entity.entity_id]['grouped_sort_order']: 99),
                    }, () => this.createCardElement2(cardConfig)));

                    areaEntities.add(entity.entity_id);
                  }
                } else {
                  areaEntitiesNoState.push(entity.entity_id);
                }
            }

            //Custom cards
            if(this.configuration.area_cards.length !== 0){
              if(this.configuration.area_cards[area.area_id]){
                //console.log(Object.entries(this.configuration.area_cards[area.area_id]));
                Object.entries(this.configuration.area_cards[area.area_id]).forEach(([k,v]) => {
                  const rowSpan = v["row_span"] ? v["row_span"] : "1";
                  const colSpan = v["col_span"] ? v["col_span"] : "1";
                  const rowSpanLg = v["row_span_lg"] ? v["row_span_lg"] : "1";
                  const colSpanLg = v["col_span_lg"] ? v["col_span_lg"] : "1";
                  const rowSpanXl = v["row_span_xl"] ? v["row_span_xl"] : "1";
                  const colSpanXl = v["col_span_xl"] ? v["col_span_xl"] : "1";

                  if(v["position"] == 'bottom'){
                    areaCustomCardsBottom.push(attachDeferredCard({
                      filename: k,
                      area_id: area.area_id,
                      rowSpan: rowSpan,
                      colSpan: colSpan,
                      rowSpanLg: rowSpanLg,
                      colSpanLg: colSpanLg,
                      rowSpanXl: rowSpanXl,
                      colSpanXl: colSpanXl,
                    }, () => this.createCardElement2(v)));
                  } else {
                    areaCustomCardsTop.push(attachDeferredCard({
                      filename: k,
                      area_id: area.area_id,
                      rowSpan: rowSpan,
                      colSpan: colSpan,
                      rowSpanLg: rowSpanLg,
                      colSpanLg: colSpanLg,
                      rowSpanXl: rowSpanXl,
                      colSpanXl: colSpanXl,
                    }, () => this.createCardElement2(v)));
                  }
                });
              }
            }

            const floor = this.floorsById.get(area.floor_id);
            //if(areaCardsByDomain.length != 0){
              data.push({
                entitiesNoState: areaEntitiesNoState,
                entitiesHidden: areaEntitiesHidden,
                entitiesDisabled: areaEntitiesDisabled,
                entities: areaEntities,
                area: area,
                cards: areaCardsByDomain,
                customCardsTop: areaCustomCardsTop,
                customCardsBottom: areaCustomCardsBottom,
	                floor: floor?.name || translateEngine(this._hass, 'area.no_floor'),
	                floorLevel: floor?.level ?? 9999,
                sort_order: (this.configuration['areas'][area.area_id] && this.configuration['areas'][area.area_id]['sort_order'] ? this.configuration['areas'][area.area_id]['sort_order']: 99),
                grouped_sort_order: (this.configuration['areas'][area.area_id] && this.configuration['areas'][area.area_id]['grouped_sort_order'] ? this.configuration['areas'][area.area_id]['grouped_sort_order']: 99),
              });
            //}
          }
        }

        if (!isCurrent()) return;
        data.sort(function (x, y) {
          let a = x.sort_order,
              b = y.sort_order;
          return a == b ? 0 : a > b ? 1 : -1;
        });

        if (!isCurrent()) return;
	        //Check if selectedArea is empty (no hash and this is first area to loop throug so set it)
	        if(this.selectedArea.length === 0){
	          this.selectedArea = data[0]['area']['area_id'];
	        }
	        this.data = data;
        this.disabledAreas = disabledAreas;

        this.startedUp = true;
      }
    }

    _average(data, domain, deviceClass) {
      return averageEntityStates(data, domain, deviceClass, {
        isAvailable: (entity) => this._isAvailableEntity(entity),
      });
    }

    _isOn(data, domain, deviceClass) {
      return countActiveEntities(data, domain, deviceClass, {
        unavailableStates: UNAVAILABLE_STATES,
        statesOff: STATES_OFF,
      });
    }

    _coverOpenCount(data, deviceClass) {
      const entities = data["cover"];
      if (!entities) {
        return undefined;
      }
      const invertCover = !!(
        this.configuration &&
        this.configuration.homepage_header &&
        this.configuration.homepage_header.invert_cover
      );
      return entities
        .filter((entity) =>
          deviceClass ? entity.attributes.device_class === deviceClass : true
        )
        .filter((entity) => !UNAVAILABLE_STATES.includes(entity.state))
        .filter((entity) => {
          const position = Number(entity.attributes.current_position);
          if (!Number.isNaN(position)) {
            return invertCover ? position === 0 : position > 0;
          }
          return invertCover
            ? STATES_OFF.includes(entity.state)
            : !STATES_OFF.includes(entity.state);
        }).length;
    }

    _climateState(data, domain){
      return localizedClimateState(data, domain, {
        hass: this._hass,
        unavailableStates: UNAVAILABLE_STATES,
        statesOff: STATES_OFF,
      });
    }

    _handleAreaDisableAllEntitiesClicked(ev){
      const areaId = ev.currentTarget.area;
      const data = this.data.find((data) => data.area.area_id == areaId);
      const key = ev.currentTarget.key;
      const value = ev.currentTarget.value;

      this._hass.callWS({
        type: 'dwains_dashboard/edit_entities_bool_value',
        entities: JSON.stringify([...data.entities]),
        key: key,
        value: value,
      }).then(
          (resp) => {
              console.log(resp);
          },
          (err) => {
              console.error('Message failed!', err);
          }
      );
    }

    _handleAreaClick(event){
      const id = event.currentTarget.dataset.areaId;
      window.location.hash = id;
      this.selectedArea = id;
      window.scrollTo(0,0);
      //this.requestUpdate();
      this._update_hass(this._hass);
    }

    _handleAreaDoubleClick(event){
      const areaId = event.currentTarget.dataset.areaId;
      const lightState = event.currentTarget.lightState;
      this._hass.callService(
        'light',
        (lightState ? "turn_off" : "turn_on"),
        undefined,
        {
          area_id: areaId,
        }
      );
    }

    _backButtonClick(){
      window.location.hash = "";
      //this.requestUpdate();
      this._update_hass(this._hass);
    }

    _handleMoreInfo(ev){
      moreInfo(ev.currentTarget.entity);
    }

    _roomDeviceActive(entity, domain) {
      if (!entity || UNAVAILABLE_STATES.includes(entity.state)) return false;
      if (domain === 'climate') return entity.state !== 'off';
      return entity.state === 'on' || entity.state === 'humidifying';
    }

    _handleAreaDeviceMoreInfo(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      const { areaId, domain } = ev.currentTarget.dataset;
      const data = this.data.find((item) => item.area.area_id === areaId);
      if (!data) return;
      const stateEntities = this._entitiesByDomain(data.entities)[domain] || [];
      if (!stateEntities.length) return;
      if (stateEntities.length === 1) {
        moreInfo(stateEntities[0].entity_id);
        return;
      }
      const entities = stateEntities.map((state) => ({
        entity_id: state.entity_id,
        area: data.area,
        friendlyName: this._entityDisplayName(state.entity_id),
      }));
      const title = domain === 'climate' ? '난방' : '가습기';
      this._popupOpens.schedule(() => {
        popUp(title, {
          type: 'custom:dwains-house-information-more-info-card',
          domain,
          entities,
          deviceClass: '',
          configuration: this.configuration,
        }, true, '');
      });
    }

    _entitiesByDomain(entities){
      return groupEntityStatesByDomain(entities, {
        states: this._hass.states,
        excludedEntities: this.configuration.entities,
        domainGroups: {
          toggle: TOGGLE_DOMAINS,
          sensor: SENSOR_DOMAINS,
          alert: ALERT_DOMAINS,
          cover: COVER_DOMAINS,
          climate: CLIMATE_DOMAINS,
          other: OTHER_DOMAINS,
        },
        deviceClasses: DEVICE_CLASSES,
        sensorDeviceClasses: this._areaSensorDeviceClasses(),
      });
    }

    async createCardElement2(config){
      if (!this.cardHelpers) {
        this.cardHelpers = await loadCardHelpers();
      }
      return createHomepageCardElement({
        helpers: this.cardHelpers,
        config,
        hass: this._hass,
        createCardElement: createCardElementSafe,
      });
    }


    async _toggleHaedamLights(turnOff) {
      if (this._haedamLightToggleBusy) return;
      this._haedamLightToggleBusy = true;
      const ids = ["light.bestin_light_3_0", "light.bestin_light_3_1", "light.yeelink_bslamp1_7225_light"];
      const desired = turnOff ? "off" : "on";
      const service = turnOff ? "turn_off" : "turn_on";
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      try {
        for (const id of ids) {
          for (let attempt = 0; attempt < 3; attempt++) {
            if (this._hass.states[id]?.state === desired) break;
            try {
              await this._hass.callService("light", service, {}, {entity_id: id});
            } catch (error) {
              console.warn("Haedam light command failed", id, error);
            }
            await sleep(500);
            for (let check = 0; check < 5 && this._hass.states[id]?.state !== desired; check++) {
              await sleep(200);
            }
          }
        }
        const missing = ids.filter(id => this._hass.states[id]?.state !== desired);
        if (missing.length) {
          this.dispatchEvent(new CustomEvent("hass-notification", {
            bubbles: true, composed: true,
            detail: {message: "해담이방 조명 상태 미확인: " + missing.join(", ")}
          }));
        }
      } finally {
        this._haedamLightToggleBusy = false;
      }
    }

    _toggle(ev) {
      closeParentDropdown(ev);
      ev.preventDefault();
      ev.stopPropagation();
      if(ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      const domain = ev.currentTarget.domain;
      if (domain === "light" && ev.currentTarget.area_id === "agibang_2") {
        void this._toggleHaedamLights(Boolean(ev.currentTarget.state));
        return;
      }
      if (TOGGLE_DOMAINS.includes(domain)) {
        this._hass.callService(
          domain,
          (ev.currentTarget.state ? "turn_off" : "turn_on"),
          undefined,
          {
            area_id: ev.currentTarget.area_id,
          }
        );
      }
    }

    _addLovelaceCard(ev) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      const area = ev.currentTarget.area;
      const areaName = ev.currentTarget.areaName;
      const position = ev.currentTarget.position;

      this._popupOpens.schedule(() => {

        popUp(translateEngine(this._hass, 'entity.add_card_to') + areaName, {
          type: "custom:dwains-create-custom-card-card",
          area: area,
          position: position,
          page: "areas",
          name: areaName,
        }, true, '');
      });
    }

    _handleAreaEditClick(ev) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      const areaId = ev.currentTarget.area_id;
      const icon = ev.currentTarget.area_icon;
      const disableArea = ev.currentTarget.disable_area;
      const hideIcon = ev.currentTarget.hide_icon;
      this._popupOpens.schedule(() => {

        popUp(translateEngine(this._hass, 'area.edit_area_button'), {
          type: "custom:dwains-edit-area-button-card",
          areaId: areaId,
          icon: icon,
          disableArea: disableArea,
          hideIcon: hideIcon,
        }, false, '');
      });
    }

    _handleEntityEditClick(ev) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      const entity = ev.currentTarget.entity;
      const configured = entitySettingsFromConfiguration(this.configuration, entity);
      const settings = {};
      for (const key of Object.keys(configured)) {
        settings[key] = ev.currentTarget[key] ?? configured[key];
      }
      this._openEntitySettings(settings);
    }

    _handleUnavailableEntityEditClick(ev) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      this._openEntitySettings(
        entitySettingsFromConfiguration(this.configuration, ev.currentTarget.entity),
      );
    }

    _openEntitySettings(settings) {
      this._popupOpens.schedule(() => {
        popUp(translateEngine(this._hass, 'entity.edit_entity'), {
          type: "custom:dwains-edit-entity-card",
          ...settings,
        }, false, '');
      });
    }

    _saveEntityBoolValue(entityId, key, value) {
      return this._hass.callWS({
        type: 'dwains_dashboard/edit_entity_bool_value',
        entityId,
        key,
        value,
      }).catch((err) => {
        console.error('Failed to update entity setting:', err);
      });
    }
    _handleEntityEditBoolValueClick(ev) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      this._saveEntityBoolValue(
        ev.currentTarget.entity,
        ev.currentTarget.key,
        ev.currentTarget.value,
      );
    }
    _handleEntityAreaVisibilityClick(ev, entityId, value) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      this._saveEntityBoolValue(entityId, 'hidden_in_area', value);
    }
    _handleAreaEditBoolValueClick(ev) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      const areaId = ev.currentTarget.areaId;
      const key = ev.currentTarget.key;
      const value = ev.currentTarget.value;

      this._hass.callWS({
        type: 'dwains_dashboard/edit_area_bool_value',
        areaId: areaId,
        key: key,
        value: value,
      }).then(
          (resp) => {
              console.log(resp);
          },
          (err) => {
              console.error('Message failed!', err);
          }
      );

    }

    _handleEntityEditCardClick(ev) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      const entityId = ev.currentTarget.entity;

      let cardConfig, mode;
      if(this.configuration['entity_cards'] && this.configuration['entity_cards'][entityId]){
        //cardConfig = this.configuration['entity_cards'][entityId];
        const friendlyName = this._entityDisplayName(entityId);
        cardConfig = {input_name: friendlyName,input_entity: entityId,...this.configuration['entity_cards'][entityId]};
        mode = "editor-element";
      }

      this._popupOpens.schedule(() => {

        popUp(translateEngine(this._hass, 'entity.edit_entity_card'), {
          type: "custom:dwains-edit-entity-card-card",
          entity_id: entityId,
          cardConfig: cardConfig,
          mode: mode,
          existingCardEdit: cardConfig ? true : false,
        }, true, '');
      });
    }

    _handleEntityEditPopupClick(ev) {
      closeParentDropdown(ev);
      ev.stopPropagation();
      const entityId = ev.currentTarget.entity;

      let cardConfig, mode;
      if(this.configuration['entities_popup'] && this.configuration['entities_popup'][entityId]){
        //cardConfig = this.configuration['entities_popup'][entityId];
        const friendlyName = this._entityDisplayName(entityId);
        cardConfig = {input_name: friendlyName,input_entity: entityId,...this.configuration['entities_popup'][entityId]};
        mode = "editor-element";
      }

      this._popupOpens.schedule(() => {

        popUp(translateEngine(this._hass, 'entity.edit_entity_popup_card'), {
          type: "custom:dwains-edit-entity-popup-card",
          entity_id: entityId,
          cardConfig: cardConfig,
          mode: mode,
          existingCardEdit: cardConfig ? true : false,
        }, true, '');
      });
    }

    _handleEntityAddToFavoritesClick(ev){
      closeParentDropdown(ev);
      ev.stopPropagation();
      const entityId = ev.currentTarget.entity;

      this._hass.callWS({
        type: 'dwains_dashboard/edit_entity_favorite',
        entityId: entityId,
        favorite: true,
      }).then(
          (resp) => {
              console.log(resp);
          },
          (err) => {
              console.error('Message failed!', err);
          }
      );
    }

    _handleEntityRemoveFromFavoritesClick(ev){
      closeParentDropdown(ev);
      ev.stopPropagation();
      const entityId = ev.currentTarget.entity;

      this._hass.callWS({
        type: 'dwains_dashboard/edit_entity_favorite',
        entityId: entityId,
        favorite: false,
      }).then(
          (resp) => {
              console.log(resp);
          },
          (err) => {
              console.error('Message failed!', err);
          }
      );

    }


    _handleAreaViewDisplayGroupedClicked(ev){
      closeParentDropdown(ev);
      ev.stopPropagation();

      const value = ev.currentTarget.value;
      const mode = this._areaViewGroupingMode();
      if(mode != 'client'){
        this.areaViewDisplayGrouped = mode == 'enabled';
        if(this.areaViewEditMode){
          this._requestAreaViewSortableRebuild();
        }
        return;
      }
      this.areaViewDisplayGrouped = value;
      Cookies.set('dwains_dashboard_areaViewDisplayGrouped', value, { expires: 365 });
      if(this.areaViewEditMode){
        this._requestAreaViewSortableRebuild();
      }
    }

    _handleAreaDisplayGroupedClicked(ev){
      closeParentDropdown(ev);
      ev.stopPropagation();

      const value = ev.currentTarget.value;
      const mode = this._areaFloorGroupingMode();
      if(mode != 'client'){
        this.areaDisplayGrouped = mode == 'enabled';
        return;
      }
      this.areaDisplayGrouped = value;
      Cookies.set('dwains_dashboard_areaDisplayGrouped', value, { expires: 365 });
    }

    _handleFavoriteEditModeClicked(ev){
      closeParentDropdown(ev);
      ev.stopPropagation();
      const value = ev.currentTarget.value;

      if(value){
        this._sortable = [];
        const sortableElements = this.shadowRoot.querySelectorAll('.sortable');
        const cardHass = this._hass;
        for(let i=0; i<sortableElements.length; i++){
          this._sortable[i] = new Sortable(sortableElements[i], {
              forceFallback: true,
              animation: 150,
              dataIdAttr: "data-entity",
              handle: '.sortable-move',
              onEnd: function(event){
                console.log(event);
                cardHass.callWS({
                    type: 'dwains_dashboard/sort_entity',
                    sortData: JSON.stringify(this.toArray()),
                    sortType: 'favorite_sort_order',
                  }).then(
                      (resp) => {
                          console.log(resp);
                      },
                      (err) => {
                          console.error('Message failed!', err);
                      }
                  );
              }
          });
        }
      } else {
        this._sortable.forEach(sortElement => sortElement.destroy());
        this._sortable = undefined;
      }
      this.favoriteEditMode = value;
    }

    _handleAreaEditModeClicked(ev){
      closeParentDropdown(ev);
      ev.stopPropagation();
      const value = ev.currentTarget.value;

      if(value){
        this._sortable = [];
        const sortableElements = this.shadowRoot.querySelectorAll('.sortable');
        const cardHass = this._hass;
        for(let i=0; i<sortableElements.length; i++){
          const sortType = (this.areaDisplayGrouped ? 'grouped_sort_order' : 'sort_order');
          this._sortable[i] = new Sortable(sortableElements[i], {
              forceFallback: true,
              animation: 150,
              dataIdAttr: "data-area-id",
              handle: '.sortable-move',
              onEnd: function(event){
                console.log(event);
                cardHass.callWS({
                    type: 'dwains_dashboard/sort_area_button',
                    sortData: JSON.stringify(this.toArray()),
                    sortType: sortType
                  }).then(
                      (resp) => {
                          console.log(resp);
                      },
                      (err) => {
                          console.error('Message failed!', err);
                      }
                  );
              }
          });
        }
      } else {
        this._sortable.forEach(sortElement => sortElement.destroy());
        this._sortable = undefined;
      }
      this.areaEditMode = value;
    }

    _destroySortables(){
      if(this._sortable){
        this._sortable.forEach(sortElement => sortElement.destroy());
        this._sortable = undefined;
      }
    }


    _roomCardKey(card) {
      return card.filename ? "card:" + card.filename : "entity:" + card.entity;
    }

    _roomCardOrder(areaId) {
      const order = this.configuration?.areas?.[areaId]?.room_card_order;
      return Array.isArray(order) ? order : [];
    }

    _mixedAreaCards(data) {
      const entities = [...this._filterUnavailableCards(data.cards)];
      const grouped = this.areaViewDisplayGrouped;
      const domainRank = domain => Number(this.configuration?.devices?.[domain]?.sort_order || 99);
      entities.sort((a,b) => grouped
        ? domainRank(a.domain) - domainRank(b.domain) || a.domain.localeCompare(b.domain) || a.grouped_sort_order - b.grouped_sort_order
        : a.sort_order - b.sort_order);
      const defaults = [...data.customCardsTop, ...entities, ...data.customCardsBottom];
      const order = this._roomCardOrder(data.area.area_id);
      if (!order.length) return defaults;
      const rank = new Map(order.map((key,index) => [key,index]));
      return defaults.sort((a,b) => (rank.get(this._roomCardKey(a)) ?? Infinity) - (rank.get(this._roomCardKey(b)) ?? Infinity) || 0);
    }

    async _saveRoomCardOrder(areaId, order) {
      if (this._roomSortSaving) return;
      this._roomSortSaving = true;
      this._roomSortables?.forEach(sort => sort.option("disabled", true));
      try {
        await this._hass.callWS({type:"dwains_dashboard/sort_room_cards",area_id:areaId,order});
        // Keep the local view responsive without mutating the shared snapshot.
        const areas = this.configuration.areas || {};
        this.configuration = {...this.configuration, areas:{...areas,[areaId]:{...areas[areaId],room_card_order:order}}};
        this.requestUpdate();
      } catch (error) {
        console.error("Room card order save failed", error);
        window.alert("카드 순서를 저장하지 못했습니다. 다시 시도해 주세요.");
      } finally {
        this._roomSortSaving = false;
        this._roomSortables?.forEach(sort => sort.option("disabled", false));
      }
    }

    _destroyRoomSortables() {
      this._roomSortables?.forEach(sort => sort.destroy());
      this._roomSortables = undefined;
      this._roomSortGrids = undefined;
    }

    _syncRoomSortables() {
      const grids = this.areaViewEditMode && this.isConnected
        ? Array.from(this.shadowRoot.querySelectorAll(".dd-room-card-sortable")) : [];
      if (this._roomSortGrids?.length === grids.length &&
          grids.every((grid,index) => grid === this._roomSortGrids[index])) return;
      this._destroyRoomSortables();
      if (!grids.length) return;
      this._roomSortGrids = grids;
      this._roomSortables = grids.map(grid => {
        let previous, originalNext;
        const owner = this;
        return new Sortable(grid, {
          forceFallback:true, animation:150, dataIdAttr:"data-room-card-id",
          handle:".sortable-move", draggable:"[data-room-card-id]",
          disabled:!!this._roomSortSaving,
          onChoose(event) {
            previous = this.toArray();
            originalNext = event.item.nextSibling;
          },
          onEnd(event) {
            const order = this.toArray();
            // Restore the element to its Lit marker before a state-driven render.
            if (event.item.parentNode === grid && (!originalNext || originalNext.parentNode === grid)) {
              grid.insertBefore(event.item, originalNext || null);
            }
            if (previous && JSON.stringify(previous) !== JSON.stringify(order)) {
              void owner._saveRoomCardOrder(grid.dataset.roomArea, order);
            }
          }
        });
      });
    }

    _requestAreaViewSortableRebuild() {
      this.updateComplete.then(() => this._syncRoomSortables());
    }

    _renderMixedAreaCards(data) {
      return html`
        <div class="grid grid-cols-2 lg-grid-cols-3 xl-grid-cols-4 gap-4 my-4 area-view-entity-sortable dd-room-card-sortable ${this.areaViewEditMode ? "" : "dd-masonry"}"
             style="grid-auto-flow:row" data-room-area="${data.area.area_id}">
          ${this._mixedAreaCards(data).map(card => card.filename
            ? this._renderAreaViewCustomCard(card) : this._renderAreaViewCard(card))}
        </div>
      `;
    }

    _renderRoomCardLayout(data) {
      if (this.areaViewEditMode || this._roomCardOrder(data.area.area_id).length) {
        return this._renderMixedAreaCards(data);
      }
      return html`${this._renderAreaViewCustomCards(data,"top")}${this._renderAreaViewCards(data)}${this._renderAreaViewCustomCards(data,"bottom")}`;
    }

    _renderRoomOrderReset(data) {
      if (!this.areaViewEditMode || !this._roomCardOrder(data.area.area_id).length) return "";
      return html`<ha-button @click=${() => this._saveRoomCardOrder(data.area.area_id, [])}>기본 카드 배치로 복귀</ha-button>`;
    }

    _handleAreaViewEditModeClicked(ev){
      closeParentDropdown(ev);
      ev.stopPropagation();
      const value = ev.currentTarget.value;
      this.areaViewEditMode = value;

      if(value){
        this._requestAreaViewSortableRebuild();
      } else {
        this._destroyRoomSortables();
      }
    }

    _handleCustomCardEditClick(ev){
      closeParentDropdown(ev);
      ev.stopPropagation();
      const areaId = ev.currentTarget.area_id;
      const filename = ev.currentTarget.filename;

      const colSpan = ev.currentTarget.colSpan;
      const rowSpan = ev.currentTarget.rowSpan;
      const colSpanLg = ev.currentTarget.colSpanLg;
      const rowSpanLg = ev.currentTarget.rowSpanLg;
      const colSpanXl = ev.currentTarget.colSpanXl;
      const rowSpanXl = ev.currentTarget.rowSpanXl;

      // The dashboard snapshot is shared by every rendered area. Editing must
      // never delete Dwains layout metadata from that authoritative object.
      const cardConfig = structuredClone(
        this.configuration.area_cards[areaId][filename],
      );
      let position = "top";
      if(cardConfig["position"]){
        //Config has the DD position key, but editor doesnt understand that so remove it and parse it to editor
        position = cardConfig["position"];
        delete cardConfig["position"];
      }

      delete cardConfig["col_span"];
      delete cardConfig["row_span"];
      delete cardConfig["col_span_lg"];
      delete cardConfig["row_span_lg"];
      delete cardConfig["col_span_xl"];
      delete cardConfig["row_span_xl"];

      this._popupOpens.schedule(() => {

        popUp(this._hass.localize("ui.components.entity.entity-picker.edit"), {
          type: "custom:dwains-create-custom-card-card",
          area: areaId,
          mode: "editor-element",
          page: "areas",
          cardConfig: cardConfig,
          position: position,
          filename: filename,
          colSpan: colSpan,
          rowSpan: rowSpan,
          colSpanLg: colSpanLg,
          rowSpanLg: rowSpanLg,
          colSpanXl: colSpanXl,
          rowSpanXl: rowSpanXl,
          }, true, '');
      });
    }

    _renderAreaButtons(data){
      if(!this.areaDisplayGrouped){
        return html`
          <div class="grid grid-cols-2 dd-overview-grid md-grid-cols-3 ${this.configuration['homepage_header']['v2_mode'] ? "lg-grid-cols-4 xl-grid-cols-5" : ""} gap-4 sortable">
            ${data.map((i) => this._renderAreaButton(i))}
          </div>`;
      } else {
        //Sort by floor
        data.sort(function (x, y) {
          let a = x.floor,
              b = y.floor;
          return a == b ? 0 : a > b ? 1 : -1;
        });

        data.sort(function (x, y) {
          let a = x.grouped_sort_order,
              b = y.grouped_sort_order;
          return a == b ? 0 : a > b ? 1 : -1;
        });

        let group = data.reduce((r, a) => {
          //console.log("a", a);
          //console.log('r', r);
          r[a.floor] = [...r[a.floor] || [], a];
          return r;
         }, {});
        //console.log("group", group);


        return html`
        <div>
        ${Object.keys(group).map((key) =>
          html`
            <div class="mb-5">
              <h3 class="font-semibold capitalize text-gray">${key.replace(/_/g, " ")}</h3>
              <div class="grid grid-cols-2 dd-overview-grid md-grid-cols-3 ${this.configuration['homepage_header']['v2_mode'] ? "lg-grid-cols-4 xl-grid-cols-5" : ""} gap-4 sortable">
              ${Object.entries(group[key]).map(([k,v]) => html`${this._renderAreaButton(v)}`)}
              </div>
            </div>
          `
        )}
        </div>
        `;
      }
    }
    _renderAreaButtonCard(area, type) {
      return html`
        <div>
          <ha-card class="p-2">
            ${translateEngine(this._hass, 'area.title')}:<br>
            <span class="break-words">
            ${area.name}
            </span>
          </ha-card>
          <ha-card>
            <div class="card-actions">
              <ha-button
                .areaId="${area.area_id}"
                .key=${"disabled"}
                .value=${false}
                @click=${this._handleAreaEditBoolValueClick}
              >
                ${translateEngine(this._hass, 'area.enable')}
              </ha-button>
            </div>
          </ha-card>
        </div>
      `;
    }
    _areaSensorDeviceClasses() {
      return areaSensorDeviceClasses(this.configuration);
    }

    _areaBinarySensorDeviceClasses() {
      return areaBinarySensorDeviceClasses(this.configuration);
    }

    _areaBinarySensorEntities() {
      return areaBinarySensorEntities(this.configuration);
    }

    _areaBinarySensorLabel(deviceClass) {
      return translateEngine(this._hass, `device.${deviceClass}`, undefined, deviceClass.replace(/_/g, " "));
    }

    _translateAreaBinarySensorText(key, replacements = {}) {
      let text = translateEngine(this._hass, key, undefined, key);
      Object.entries(replacements).forEach(([replacementKey, replacementValue]) => {
        text = text.replace(new RegExp(`\\{${replacementKey}\\}`, "g"), replacementValue);
      });
      return text;
    }

    _isAvailableEntity(entity) {
      return entity && !UNAVAILABLE_STATES.includes(entity.state);
    }

    _areaBinarySensorSummary(deviceClass, activeCount) {
      const label = this._areaBinarySensorLabel(deviceClass);
      return this._translateAreaBinarySensorText(
        summaryTranslationKey(deviceClass, activeCount),
        {
        count: activeCount,
        label,
        },
      );
    }

    _entityBelongsToArea(entityId, areaId) {
      return entityBelongsToArea(entityId, areaId, {
        entitiesById: this.entitiesById,
        entities: this.entities,
        devicesById: this.devicesById,
      });
    }

    _areaEntityIdsForArea(areaId) {
      return (this.entitiesByAreaId?.get(areaId) || [])
        .filter((entity) => !entity.hidden_by)
        .filter((entity) => !(this.configuration['entities'][entity.entity_id] && this.configuration['entities'][entity.entity_id]['disabled']))
        .filter((entity) => this._hass.states[entity.entity_id])
        .map((entity) => entity.entity_id);
    }

    _binarySensorStateLabel(entity) {
      if(!entity){
        return "";
      }
      const deviceClass = entity.attributes.device_class || "_";
      return (
        this._hass.localize(`component.binary_sensor.entity_component.${deviceClass}.state.${entity.state}`) ||
        this._hass.localize(`component.binary_sensor.entity_component._.state.${entity.state}`) ||
        entity.state
      );
    }

    _areaBinarySensorValues(area) {
      const areaId = area.area_id;
      return collectAreaBinarySensorValues({
        areaId,
        areaEntityIds: this._areaEntityIdsForArea(areaId),
        states: this._hass.states,
        deviceClasses: this._areaBinarySensorDeviceClasses(),
        explicitEntityIds: this._areaBinarySensorEntities(),
        unavailableStates: UNAVAILABLE_STATES,
        offStates: STATES_OFF,
        belongsToArea: (entityId, targetAreaId) => (
          this._entityBelongsToArea(entityId, targetAreaId)
        ),
        summary: (deviceClass, count) => (
          this._areaBinarySensorSummary(deviceClass, count)
        ),
        displayName: (entityId) => this._entityDisplayName(entityId),
        stateLabel: (entity) => this._binarySensorStateLabel(entity),
      });
    }

    _roomAqiValue(ids) {
      const values = [];
      for (const id of ids) {
        const entity = this._hass.states[id];
        if (!id.startsWith('sensor.') || entity?.attributes?.device_class !== 'aqi'
          || entity.attributes.valid_sources !== undefined || entity.attributes.total_sources !== undefined
          || typeof entity.state !== 'string' || entity.state.trim() === '') continue;
        const value = Number(entity.state);
        if (Number.isFinite(value) && value >= 0) values.push(Math.round(value));
      }
      return values.length ? Math.max(...values) : null;
    }

    _roomAqiColor(value) {
      return value <= 50 ? '#22c55e' : value <= 100 ? '#facc15'
        : value <= 150 ? '#fb923c' : value <= 200 ? '#ef4444'
        : value <= 300 ? '#a855f7' : '#a52a46';
    }

    _laundryWindowBadgeState(area) {
      if (area?.area_id !== 'setagsil' && area?.name?.trim() !== '세탁실') return null;
      const entity = this._hass?.states?.['cover.setagsilcangmun_window'];
      const state = entity?.state;
      const active = state === 'open' || state === 'opening' || state === 'closing';
      const icon = state === 'closed' ? 'mdi:window-closed-variant'
        : active ? 'mdi:window-open-variant' : 'mdi:window-closed-variant';
      const color = active
        ? 'var(--state-cover-window-' + state + '-color, var(--state-cover-' + state + '-color, var(--state-cover-active-color, #9575CD)))'
        : '#A3A7AD';
      const title = ({open:'창문 열림',closed:'창문 닫힘',opening:'창문 열리는 중',closing:'창문 닫히는 중'})[state] || '창문 상태 확인 불가';
      return {icon,color,title};
    }

    _renderAreaButton(data){
      const entitiesByDomain = this._entitiesByDomain(
        data.entities
      );

      //console.log(entitiesByDomain);

      const sensors = [];
      SENSOR_DOMAINS.forEach((domain) => {
        if (!(domain in entitiesByDomain)) {
          return;
        }
        this._areaSensorDeviceClasses().forEach((deviceClass) => {
          if (
            entitiesByDomain[domain].some(
              (entity) => entity.attributes.device_class === deviceClass
            )
          ) {
            const average = this._average(entitiesByDomain, domain, deviceClass);
            if(average){
              sensors.push(average);
            }
          }
        });
      });
      sensors.push(...this._areaBinarySensorValues(data.area));

      // Room motion mini badge: use the live HA binary_sensor state independently
      // of the room entity cards. Explicitly include the BESTIN hallway sensor
      // even when it is hidden in the area or has no device_class metadata.
      // The room registry may contain hidden entities, so do not use the
      // filtered _areaEntityIdsForArea list here. Include off sensors too.
      const ddMotionIds = new Set([
        ...(this.entitiesByAreaId?.get(data.area.area_id) || []).map((entry) => entry.entity_id),
        ...(data.entities || []),
      ]);
      const ddMotionEntities = [...ddMotionIds]
        .map((entityId) => this._hass.states[entityId])
        .filter((entity) => entity?.entity_id?.startsWith('binary_sensor.')
          && (['motion', 'occupancy', 'presence', 'moving'].includes(entity.attributes?.device_class)
            || /(motion|occupancy|presence|jaesil|dongche)/i.test(entity.entity_id)));
      const ddIsHallway = data.area.name?.trim() === '복도' || data.area.area_id === 'bogdo';
      const ddHallMotion = this._hass.states['binary_sensor.bogdo_bogdomosyeonsenseo_motion'];
      if (ddIsHallway && ddHallMotion && !ddMotionEntities.some((entity) => entity.entity_id === ddHallMotion.entity_id)) {
        ddMotionEntities.push(ddHallMotion);
      }
      const ddMotionActive = ddMotionEntities.some((entity) => entity.state === 'on');

      const ddAqiValue = this._roomAqiValue(ddMotionIds);
      const ddAqiBadge = ddAqiValue === null ? '' : html`
        <span class="info-badge room-aqi-badge inline-flex items-center px-1 py-0.5 rounded text-xs font-medium"
          style=${`color: ${this._roomAqiColor(ddAqiValue)};`}
          title=${`AQI ${ddAqiValue}`} aria-label=${`AQI ${ddAqiValue}`}>${ddAqiValue}</span>`;
      const configuredArea = this.configuration['areas']
        ? this.configuration['areas'][data.area.area_id]
        : undefined;
      const hideAreaIcon = configuredArea && configuredArea['hide_icon'];
      const areaIcon = hideAreaIcon
        ? ""
        : ((configuredArea && configuredArea['icon']) || data.area.icon || "mdi:texture-box");

      return html`
        <div class="relative" data-area-id='${data.area.area_id}'>
          <div
            class="flex justify-between h-44 p-3 area-button ${this.selectedArea == data.area.area_id && !this.configuration['homepage_header']['v2_mode'] ? 'current' : ''}"
            data-area-id='${data.area.area_id}'
            @click=${this._handleAreaClick}
            .lightState=${this._isOn(entitiesByDomain, 'light')}
            @dblclick="${this._handleAreaDoubleClick}"
          >
            <div class="h-full flex flex-wrap content-between">
              <div class="w-full ha-icon">
                ${areaIcon ? html`
                  <ha-icon
                    class="h-14 w-14"
                    style="color: var(--primary-color);"
                    .hass=${this._hass}
                    .icon=${areaIcon}
                  ></ha-icon>
                ` : ""}
              </div>
              <div class="w-full">
                <h3 class="font-semibold text-lg">${data.area.name}</h3>
                ${sensors.length
                  ? html`
                    <div
                      class="sensors text-gray"
                      title="${sensors.join(" - ")}"
                    >
                      ${sensors.map((sensor, index) => html`
                        <span class="sensor-chip">${sensor}</span>${index < sensors.length - 1 ? html`<span class="sensor-separator"> - </span>` : ""}
                      `)}
                    </div>`
                  : ""
                }
                <span class="text-gray text-sm capitalize">${this._climateState(entitiesByDomain, 'climate')}</span>
              </div>
            </div>
            <div class="row-span-2 text-right space-y-0.5 info ${ddAqiValue !== null ? 'room-aqi-info' : ''}">
              ${TOGGLE_DOMAINS.map((domain) => {
                const on = domain in entitiesByDomain ? this._isOn(entitiesByDomain, domain) : 0;
                const visible = domain in entitiesByDomain && (domain === 'light' || on);
                const badge = visible ? html`
                  <span
                    class="info-badge toggle-badge inline-flex items-center px-1 py-0.5 rounded text-xs font-medium"
                    .domain=${domain}
                    .area_id=${data.area.area_id}
                    .state=${on}
                    @click=${this._toggle}
                  >
                    <ha-icon class="${on ? 'on' : 'off'} w-6 h-6 mr-0.5"
                      .icon=${DOMAIN_STATE_ICONS[domain][on ? 'on' : 'off']}></ha-icon>
                    ${on}
                  </span>` : '';
                if (domain === 'fan' && ddAqiValue !== null) {
                  return visible ? html`<div class="room-fan-aqi-pair">${badge}${ddAqiBadge}</div><br>`
                    : html`${ddAqiBadge}<br>`;
                }
                return visible ? html`${badge}<br>` : '';
              })}
              ${['climate', 'humidifier'].map((domain) => {
                const entities = entitiesByDomain[domain];
                if (!entities || !entities.length) return '';
                const active = entities.some((entity) => this._roomDeviceActive(entity, domain));
                const color = active
                  ? (domain === 'climate' ? '#facc15' : 'var(--primary-color, #38bdf8)')
                  : '#A3A7AD';
                const title = domain === 'climate' ? '난방' : '가습기';
                return html`
                  <span
                    class="info-badge room-device-badge inline-flex items-center px-1 py-0.5 rounded text-xs font-medium"
                    data-area-id=${data.area.area_id}
                    data-domain=${domain}
                    title=${title}
                    role="button"
                    tabindex="0"
                    @click=${this._handleAreaDeviceMoreInfo}
                    @keydown=${(ev) => {
                      if (ev.key === 'Enter' || ev.key === ' ') this._handleAreaDeviceMoreInfo(ev);
                    }}
                  >
                    <ha-icon class="w-6 h-6" style=${`color: ${color};`}
                      .icon=${DOMAIN_STATE_ICONS[domain][active ? 'on' : 'off']}>
                    </ha-icon>
                  </span><br>
                `;
              })}
              ${ALERT_DOMAINS.map((domain) => {
                if (!(domain in entitiesByDomain)) {
                  return "";
                }
                return DEVICE_CLASSES[domain].map((deviceClass) => {
                  // The motion/presence badge above is always visible and has no
                  // number. Do not duplicate it as the old on-only count badge.
                  if (['motion', 'occupancy', 'presence', 'moving'].includes(deviceClass)) return '';
                  const isOn = this._isOn(entitiesByDomain, domain, deviceClass);
                  if(isOn){
                    return html`
                      ${DOMAIN_STATE_ICONS[domain][deviceClass]
                        ? html`
                          <span class="info-badge inline-flex items-center px-1 py-0.5 rounded text-xs font-medium">
                            <ha-icon
                              class="w-6 h-6 mr-0.5"
                              .icon=${DOMAIN_STATE_ICONS[domain][deviceClass]}
                            ></ha-icon> ${isOn}
                          </span><br>`
                        : ""}
                    `
                  }
                });
              })}
              ${COVER_DOMAINS.map((domain) => {
                if (!(domain in entitiesByDomain)) {
                  return "";
                }
                return DEVICE_CLASSES[domain].map((deviceClass) => {
                  const isOn = this._coverOpenCount(entitiesByDomain, deviceClass);
                  if(isOn){
                    return html`
                      ${DOMAIN_STATE_ICONS[domain][deviceClass]
                        ? html`
                          <span class="info-badge inline-flex items-center px-1 py-0.5 rounded text-xs font-medium">
                            <ha-icon
                              class="w-6 h-6 mr-0.5"
                              .icon=${DOMAIN_STATE_ICONS[domain][deviceClass]}
                            ></ha-icon> ${isOn}
                          </span><br>`
                        : ""}
                    `
                  }
                });
              })}
              ${OTHER_DOMAINS.map((domain) => {
                if (domain === 'humidifier') return '';
                if (!(domain in entitiesByDomain)) {
                  return "";
                }
                const isOn = this._isOn(entitiesByDomain, domain);
                if(isOn){
                  return OTHER_DOMAINS.includes(domain)
                    ? html`
                      <span class="info-badge inline-flex items-center px-1 py-0.5 rounded text-xs font-medium">
                        <ha-icon
                          class="${isOn ? 'on' : 'off'} w-6 h-6 mr-0.5"
                          .icon=${DOMAIN_STATE_ICONS[domain][isOn ? "on" : "off"]}
                        >
                        </ha-icon>
                        ${isOn}
                      </span><br>
                      `
                    : "";
                }
              })}
              ${this._laundryWindowBadgeState(data.area) ? html`
                <span class="info-badge room-window-badge inline-flex items-center px-1 py-0.5 rounded text-xs font-medium"
                  title=${this._laundryWindowBadgeState(data.area).title} aria-label=${this._laundryWindowBadgeState(data.area).title}>
                  <ha-icon class="w-6 h-6" style=${'color: ' + this._laundryWindowBadgeState(data.area).color + '; transform: scale(0.83); transform-origin: center;'}
                    .icon=${this._laundryWindowBadgeState(data.area).icon}></ha-icon>
                </span><br>
              ` : ''}
              ${ddMotionEntities.length ? html`
                <span class="info-badge room-motion-badge inline-flex items-center px-1 py-0.5 rounded text-xs font-medium"
                  title=${ddMotionActive ? '모션 감지' : '모션 미감지'}>
                  <ha-icon class="w-6 h-6"
                    style=${`color: ${ddMotionActive ? '#22c55e' : '#A3A7AD'}; transform: scale(0.83); transform-origin: center;`}
                    .icon=${'mdi:motion-sensor'}></ha-icon>
                </span><br>
              ` : ''}
            </div>
          </div>
          ${this.areaEditMode ? html`
            <ha-card>
              <div class="card-actions-multiple">
                <div class="sortable-move">
                  <ha-icon
                    .icon=${"mdi:cursor-move"}
                  >
                  </ha-icon>
                </div>
                <ha-button
                  .area_id=${data.area.area_id}
                  .area_icon=${this.configuration['areas'][data.area.area_id] && this.configuration['areas'][data.area.area_id]['icon'] ? this.configuration['areas'][data.area.area_id]['icon']: ""}
                  .disable_area=${this.configuration['areas'][data.area.area_id] && this.configuration['areas'][data.area.area_id]['disabled'] ? this.configuration['areas'][data.area.area_id]['disabled']: false}
                  .hide_icon=${this.configuration['areas'][data.area.area_id] && this.configuration['areas'][data.area.area_id]['hide_icon'] ? this.configuration['areas'][data.area.area_id]['hide_icon']: false}

                  @click=${this._handleAreaEditClick}
                >
                  ${this._hass.localize("ui.components.entity.entity-picker.edit")}
                </ha-button>
              </div>
            </ha-card>
            ` : ""}
        </div>
      `;
    }


    _renderAreaViewCustomCards(data, position){
      return html`
      <div class="grid grid-flow-row-dense grid-cols-2 lg-grid-cols-3 xl-grid-cols-4 gap-4 my-4">
        ${position == "bottom" ?  data.customCardsBottom.map((i) =>
          html`${this._renderAreaViewCustomCard(i)}`
        ) : data.customCardsTop.map((i) =>
          html`${this._renderAreaViewCustomCard(i)}`
        )}
      </div>
      `;
    }
	    _renderAreaViewCustomCard(data){
	      return html`
	      <div data-room-card-id="${this._roomCardKey(data)}" class="col-span-${data.colSpan} row-span-${data.rowSpan} lg-col-span-${data.colSpanLg} lg-row-span-${data.rowSpanLg} xl-col-span-${data.colSpanXl} xl-row-span-${data.rowSpanXl} relative">
	        <div>
	          <dd-lazy-card .card=${data.card} .cardFactory=${data.cardFactory} .hass=${this._hass}></dd-lazy-card>
	        </div>
        ${this.areaViewEditMode ? html`
        <ha-card>
          <div class="card-actions-multiple">
            <div class="sortable-move" role="button" aria-label="카드 이동"><ha-icon .icon=${"mdi:cursor-move"}></ha-icon></div>
            <ha-button
              @click=${this._handleCustomCardEditClick}
              .area_id=${data.area_id}
              .filename=${data.filename}
              .rowSpan=${data.rowSpan}
              .colSpan=${data.colSpan}
              .rowSpanLg=${data.rowSpanLg}
              .colSpanLg=${data.colSpanLg}
              .rowSpanXl=${data.rowSpanXl}
              .colSpanXl=${data.colSpanXl}
            >
            ${this._hass.localize("ui.components.entity.entity-picker.edit")}
            </ha-button>
          </div>
        </ha-card>` : ""}
      </div>
      `;
    }

	    _hideUnavailableEntitiesEnabled(){
	      return !!(this.configuration && this.configuration.homepage_header && this.configuration.homepage_header.hide_unavailable_entities);
	    }

	    _filterUnavailableCards(cards){
	      if(this.areaViewEditMode || this.favoriteEditMode || !this._hideUnavailableEntitiesEnabled()){
	        return cards;
	      }
	      return cards.filter((card) => {
	        const stateObj = this._hass.states[card.entity];
	        return !(stateObj && stateObj.state === "unavailable");
	      });
	    }

	    _renderAreaViewCards(data){
	      const cards = this._filterUnavailableCards(data.cards);
	      if(!this.areaViewDisplayGrouped){
	        cards.sort(function (x, y) {
	          let a = x.sort_order,
	              b = y.sort_order;
	          return a == b ? 0 : a > b ? 1 : -1;
	        });

	        return html`
	        <div class="grid grid-flow-row-dense grid-cols-2 lg-grid-cols-3 xl-grid-cols-4 gap-4 sortable area-view-entity-sortable ${this.areaViewEditMode ? "" : "dd-masonry"}">
	          ${cards.map((i) =>
	            html`${this._renderAreaViewCard(i)}`
	          )}
	        </div>
	        `;
	      } else {
	        cards.sort(function (x, y) {
          let a = x.grouped_sort_order,
              b = y.grouped_sort_order;
          return a == b ? 0 : a > b ? 1 : -1;
        });

	        let group = cards.reduce((r, a) => {
          //console.log("a", a);
          //console.log('r', r);
          r[a.domain] = [...r[a.domain] || [], a];
          return r;
         }, {});
        //console.log("group", group);

        let sortedGroup = Object.keys(group).sort((x,y) => {
          let a = this.configuration['devices'][x] && this.configuration['devices'][x]['sort_order'] ? this.configuration['devices'][x]['sort_order'] : 99,
              b = this.configuration['devices'][y] && this.configuration['devices'][y]['sort_order'] ? this.configuration['devices'][y]['sort_order'] : 99;
          return a == b ? 0 : a > b ? 1 : -1;
         });

        //console.log("sortedgroup", sortedGroup);

        //console.log(group);

        return html`
        <div>
        ${sortedGroup.map((key) =>
          html`
            <div class="mb-5">
              <h3 class="font-semibold capitalize text-gray">${translateEngine(this._hass, 'device.'+key)}</h3>
              <div class="grid grid-flow-row-dense grid-cols-2 lg-grid-cols-3 xl-grid-cols-4 gap-4 sortable area-view-entity-sortable">
                ${Object.entries(group[key]).map(([k,v]) => html`${this._renderAreaViewCard(v)}`)}
              </div>
            </div>
          `
        )}
        </div>
        `;
      }
    }
    _renderEntityAreaVisibilityAction(entity) {
      const hiddenInArea = this.configuration?.entities?.[entity]?.hidden_in_area === true;
      return html`
        <ha-list-item
          graphic="icon"
          @click=${(ev) => this._handleEntityAreaVisibilityClick(
            ev,
            entity,
            !hiddenInArea,
          )}
        >
          <div slot="graphic">
            <ha-icon .icon=${hiddenInArea ? "mdi:eye" : "mdi:eye-off"}></ha-icon>
          </div>
          ${translateEngine(
            this._hass,
            hiddenInArea ? 'entity.unhide_in_area' : 'entity.hide_in_area',
          )}
        </ha-list-item>
      `;
    }

    _renderAreaViewCard(data){
      return html`
	      <div
            data-room-card-id="${this._roomCardKey(data)}"
	        data-entity='${data.entity}'
	        class="col-span-${data.colSpan} row-span-${data.rowSpan} lg-col-span-${data.colSpanLg} lg-row-span-${data.rowSpanLg} xl-col-span-${data.colSpanXl} xl-row-span-${data.rowSpanXl} relative"
	      >
	        <div>
	          <dd-lazy-card .card=${data.card} .cardFactory=${data.cardFactory} .hass=${this._hass}></dd-lazy-card>
	        </div>
        ${this.areaViewEditMode ? html`
        <ha-card>
          <div class="card-actions-multiple">
            <div class="sortable-move">
              <ha-icon
                .icon=${"mdi:cursor-move"}
              >
              </ha-icon>
            </div>
            <ha-dropdown
              class="ha-icon-overflow-menu-overflow"
              corner="BOTTOM_START"
              absolute
            >
              <ha-icon-button
                label=${this._hass.localize("ui.common.overflow_menu")}
                .path=${mdiDotsVertical}
                slot="trigger"
              ></ha-icon-button>
                <ha-list-item
                  graphic="icon"
                  .entity="${data.entity}"
                  .friendlyName="${data.friendlyName}"
                  .disableEntity=${data.disableEntity}
                  .hideEntity=${data.hideEntity}
                  .excludeEntity=${data.excludeEntity}
                  .rowSpan=${data.rowSpan}
                  .colSpan=${data.colSpan}
                  .rowSpanLg=${data.rowSpanLg}
                  .colSpanLg=${data.colSpanLg}
                  .rowSpanXl=${data.rowSpanXl}
                  .colSpanXl=${data.colSpanXl}
                  .customCard=${data.customCard}
                  .customPopup=${data.customPopup}
                  @click=${this._handleEntityEditClick}
                >
                  <div slot="graphic">
                    <ha-icon .icon=${"mdi:cog"}></ha-icon>
                  </div>
                  ${translateEngine(this._hass, 'entity.settings')}
                </ha-list-item>
                ${data.entity != 't' ? html `
                  <ha-list-item
                    graphic="icon"
                    .entity="${data.entity}"
                    @click="${this._handleEntityEditCardClick}"
                  >
                    <div slot="graphic">
                      <ha-icon .icon=${"mdi:pencil"}></ha-icon>
                    </div>
                    ${translateEngine(this._hass, 'entity.entity_card')}
                  </ha-list-item>` : ""
                }
                ${data.entity != 't' ? html `
                  <ha-list-item
                    graphic="icon"
                    .entity="${data.entity}"
                    @click="${this._handleEntityEditPopupClick}"
                  >
                    <div slot="graphic">
                      <ha-icon .icon=${"mdi:pencil-box-multiple"}></ha-icon>
                    </div>
                    ${translateEngine(this._hass, 'entity.popup_card')}
                  </ha-list-item>` : ""
                }
                ${!data.isFavorite ? html `
                  <ha-list-item
                    graphic="icon"
                    .entity="${data.entity}"
                    @click="${this._handleEntityAddToFavoritesClick}"
                  >
                    <div slot="graphic">
                      <ha-icon .icon=${"mdi:tag-heart"}></ha-icon>
                    </div>
                    ${translateEngine(this._hass, 'entity.add_to_favorites')}
                  </ha-list-item>` : ""
                }
                <ha-list-item
                  graphic="icon"
                  .entity="${data.entity}"
                  .key=${"excluded"}
                  .value=${true}
                  @click=${this._handleEntityEditBoolValueClick}
                >
                  <div slot="graphic">
                    <ha-icon .icon=${"mdi:table-eye-off"}></ha-icon>
                  </div>
                  ${translateEngine(this._hass, 'entity.exclude')}
                </ha-list-item>
                <ha-list-item
                  graphic="icon"
                  .entity="${data.entity}"
                  .key=${"hidden"}
                  .value=${true}
                  @click=${this._handleEntityEditBoolValueClick}
                >
                  <div slot="graphic">
                    <ha-icon .icon=${"mdi:eye-off"}></ha-icon>
                  </div>
                  ${translateEngine(this._hass, 'entity.hide')}
                </ha-list-item>
                ${this._renderEntityAreaVisibilityAction(data.entity)}
                <ha-list-item
                  graphic="icon"
                  .entity="${data.entity}"
                  .key=${"disabled"}
                  .value=${true}
                  @click=${this._handleEntityEditBoolValueClick}
                >
                  <div slot="graphic">
                    <ha-icon .icon=${"mdi:tray-remove"}></ha-icon>
                  </div>
                  ${translateEngine(this._hass, 'entity.disable')}
                </ha-list-item>
            </ha-dropdown>
          </div>
        </ha-card>` : ""}
      </div>
      `;
    }
    _renderAreaViewEntityCard(entity, type) {
      const recoveryActions = entityRecoveryActions(
        this.configuration,
        entity,
        type,
      );
      return html`
        <div>
          <ha-card class="p-2">
            ${translateEngine(this._hass, 'entity.title')}:<br>
            <span class="break-words">
            ${entity}
            </span>
          </ha-card>
          <ha-card>
            <div class="card-actions">
              ${recoveryActions.map((action) => html`
                <ha-button
                  .entity="${entity}"
                  .key=${action.key}
                  .value=${false}
                  @click=${this._handleEntityEditBoolValueClick}
                >
                  ${translateEngine(this._hass, action.translationKey)}
                </ha-button>
              `)}
              <ha-button
                .entity="${entity}"
                @click=${this._handleUnavailableEntityEditClick}
              >
                <ha-svg-icon .path=${mdiCog}></ha-svg-icon>
                ${translateEngine(this._hass, 'entity.settings')}
              </ha-button>
            </div>
          </ha-card>
        </div>
      `;
    }

    _renderAreaView(data){
        //Make the cards grid
        // var outObject = data.cards.reduce(function(a, e) {
        //   // GROUP BY estimated key (estKey), well, may be a just plain key
        //   // a -- Accumulator result object
        //   // e -- sequentally checked Element, the Element that is tested just at this itaration

        //   // new grouping name may be calculated, but must be based on real value of real field
        //   let estKey = (e['domain']);

        //   (a[estKey] ? a[estKey] : (a[estKey] = null || [])).push(e);
        //   return a;
        // }, {});
        // Object.keys(outObject).forEach((key, index) => {
        //     //console.log(`${key}: ${outObject[key]}`);
        //     outObject[key].map(child => console.log(child));
        // });

	        this.__ddVisited = this.__ddVisited || {};
	        if(this.selectedArea == data.area.area_id){
	          this.__ddVisited[data.area.area_id] = true;
	        }

	        if(!this.__ddVisited[data.area.area_id]){
	          return html``;
	        }

        const visible = this.selectedArea == data.area.area_id ? "block" : "hidden";

        data.cards.sort(function (x, y) {
          let a = x.domain,
              b = y.domain;
          return a == b ? 0 : a > b ? 1 : -1;
        });

        return html`
          <div class="dd-area-view w-full mb-12 ${visible}" id="${data.area.area_id}">
            <div class="dd-area-view-header dd-detail-view-header flex justify-between">
              <div class="dd-area-view-title dd-detail-view-title sticky top-0">
                <h2 class="font-semibold text-lg">
                  ${data.area.name}
                </h2>
                <span class="text-gray">
                  ${data.cards.length} ${translateEngine(this._hass, 'entity.title_plural')}
                </span>
              </div>
              <div>
                <ha-dropdown
                  class="ha-icon-overflow-menu-overflow"
                  corner="BOTTOM_START"
                  absolute
                >
                  <ha-icon-button
                    label=${this._hass.localize("ui.common.overflow_menu")}
                    .path=${mdiDotsVertical}
                    slot="trigger"
                  ></ha-icon-button>
                    ${this._areaViewGroupingMode() == 'client' ? html`
                      ${!this.areaViewDisplayGrouped ? html `
                        <ha-list-item
                          graphic="icon"
                          .value=${true}
                          @click=${this._handleAreaViewDisplayGroupedClicked}
                        >
                          <div slot="graphic">
                            <ha-icon .icon=${"mdi:format-list-group"}></ha-icon>
                          </div>
                          ${translateEngine(this._hass, 'entity.group')}
                        </ha-list-item>` : html `
                        <ha-list-item
                          graphic="icon"
                          .value=${false}
                          @click=${this._handleAreaViewDisplayGroupedClicked}
                        >
                          <div slot="graphic">
                          <ha-icon .icon=${"mdi:grid"}></ha-icon>
                          </div>
                          ${translateEngine(this._hass, 'entity.ungroup')}
                        </ha-list-item>
                        `
                      }
                    ` : ""}
                    ${this._hass.user.is_admin ? html`
                      ${this.areaViewEditMode ? html `
                        <ha-list-item
                          graphic="icon"
                          .value=${false}
                          @click=${this._handleAreaViewEditModeClicked}
                        >
                          <div slot="graphic">
                            <ha-svg-icon .path=${mdiCog}></ha-svg-icon>
                          </div>
                          ${translateEngine(this._hass, 'global.disable_edit_mode')}
                        </ha-list-item>` : html `
                        <ha-list-item
                          graphic="icon"
                          .value=${true}
                          @click=${this._handleAreaViewEditModeClicked}
                        >
                          <div slot="graphic">
                            <ha-svg-icon .path=${mdiCog}></ha-svg-icon>
                          </div>
                          ${translateEngine(this._hass, 'global.enable_edit_mode')}
                        </ha-list-item>
                        `
                      }
                    ` : ""}
                </ha-dropdown>
              </div>
            </div>

            ${this.areaViewEditMode ? html `
            <ha-card class="card-actions-centered">
              <ha-button
                .area=${data.area.area_id}
                .key=${"disabled"}
                .value=${true}
                @click=${this._handleAreaDisableAllEntitiesClicked}
              >
                ${translateEngine(this._hass, 'entity.disable_all')}
              </ha-button>
              <ha-button
                .area=${data.area.area_id}
                .key=${"hidden"}
                .value=${true}
                @click=${this._handleAreaDisableAllEntitiesClicked}
              >
                ${translateEngine(this._hass, 'entity.hide_all')}
              </ha-button>
            </ha-card>

            <button type="button"
              @click=${this._addLovelaceCard}
              .area=${data.area.area_id}
              .areaName=${data.area.name}
              .position=${"top"}
              class="cursor-pointer my-4 relative block w-full border-2 border-gray-300 border-dashed rounded-lg p-12 text-center hover:border-gray-400 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500">
              <svg class="mx-auto h-12 w-12 text-gray" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 14v6m-3-3h6M6 10h2a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v2a2 2 0 002 2zm10 0h2a2 2 0 002-2V6a2 2 0 00-2-2h-2a2 2 0 00-2 2v2a2 2 0 002 2zM6 20h2a2 2 0 002-2v-2a2 2 0 00-2-2H6a2 2 0 00-2 2v2a2 2 0 002 2z" />
              </svg>
              <span class="mt-2 block text-sm font-medium text-gray">
                ${this._hass.localize("ui.panel.lovelace.editor.edit_card.add")}
              </span>
            </button>` : "" }

            ${this._renderRoomOrderReset(data)}
            ${this._renderRoomCardLayout(data)}

            ${this.areaViewEditMode ? html `
              ${data.entitiesNoState.length ? html`
                <div class="mb-5">
                  <h3 class="font-semibold capitalize text-gray">${translateEngine(this._hass, 'entity.unavailable')}</h3>
                  <div class="grid grid-flow-row-dense grid-cols-2 lg-grid-cols-3 gap-4">
                  ${data.entitiesNoState.map((entity) =>
                      html`${this._renderAreaViewEntityCard(entity, 'noState')}`
                  )}
                  </div>
                </div>` : ""
              }
              ${data.entitiesHidden.length ? html`
                <div class="mb-5">
                  <h3 class="font-semibold capitalize text-gray">${translateEngine(this._hass, 'entity.hidden')}</h3>
                  <div class="grid grid-flow-row-dense grid-cols-2 lg-grid-cols-3 gap-4">
                  ${data.entitiesHidden.map((entity) =>
                      html`${this._renderAreaViewEntityCard(entity, 'hidden')}`
                  )}
                  </div>
                </div>` : ""
              }
              ${data.entitiesDisabled.length ? html`
                <div class="mb-5">
                  <h3 class="font-semibold capitalize text-gray">${translateEngine(this._hass,'entity.disabled')}</h3>
                  <div class="grid grid-flow-row-dense grid-cols-2 lg-grid-cols-3 gap-4">
                  ${data.entitiesDisabled.map((entity) =>
                      html`${this._renderAreaViewEntityCard(entity, 'disabled')}`
                  )}
                  </div>
                </div>` : ""
              }
            `: ""}

            ${this.areaViewEditMode ? html `
            <button type="button"
              @click=${this._addLovelaceCard}
              .area=${data.area.area_id}
              .areaName=${data.area.name}
              .position=${"bottom"}
              class="cursor-pointer my-4 relative block w-full border-2 border-gray-300 border-dashed rounded-lg p-12 text-center hover:border-gray-400 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500">
              <svg class="mx-auto h-12 w-12 text-gray" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 14v6m-3-3h6M6 10h2a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v2a2 2 0 002 2zm10 0h2a2 2 0 002-2V6a2 2 0 00-2-2h-2a2 2 0 00-2 2v2a2 2 0 002 2zM6 20h2a2 2 0 002-2v-2a2 2 0 00-2-2H6a2 2 0 00-2 2v2a2 2 0 002 2z" />
              </svg>
              <span class="mt-2 block text-sm font-medium text-gray">
                ${this._hass.localize("ui.panel.lovelace.editor.edit_card.add")}
              </span>
            </button>` : "" }
          </div>`;
    }

	    _renderFavoriteViewCard(data){
	      return html`
	      <div data-entity='${data.entity}' class="col-span-${data.colSpan} row-span-${data.rowSpan} lg-col-span-${data.colSpanLg} lg-row-span-${data.rowSpanLg}  relative">
	        <div>
	          <dd-lazy-card .card=${data.card} .cardFactory=${data.cardFactory} .hass=${this._hass}></dd-lazy-card>
	        </div>
        ${this.favoriteEditMode ? html`
        <ha-card>
          <div class="card-actions-multiple">
            <div class="sortable-move">
              <ha-icon
                .icon=${"mdi:cursor-move"}
              >
              </ha-icon>
            </div>
            <ha-dropdown
              class="ha-icon-overflow-menu-overflow"
              corner="BOTTOM_START"
              absolute
            >
              <ha-icon-button
                label=${this._hass.localize("ui.common.overflow_menu")}
                .path=${mdiDotsVertical}
                slot="trigger"
              ></ha-icon-button>
                <ha-list-item
                  graphic="icon"
                  .entity="${data.entity}"
                  .friendlyName="${data.friendlyName}"
                  .disableEntity=${data.disableEntity}
                  .hideEntity=${data.hideEntity}
                  .excludeEntity=${data.excludeEntity}
                  .rowSpan=${data.rowSpan}
                  .colSpan=${data.colSpan}
                  .rowSpanLg=${data.rowSpanLg}
                  .colSpanLg=${data.colSpanLg}
                  .rowSpanXl=${data.rowSpanXl}
                  .colSpanXl=${data.colSpanXl}
                  .customCard=${data.customCard}
                  .customPopup=${data.customPopup}
                  @click=${this._handleEntityEditClick}
                >
                  <div slot="graphic">
                    <ha-icon .icon=${"mdi:cog"}></ha-icon>
                  </div>
                  ${translateEngine(this._hass, 'entity.settings')}
                </ha-list-item>
                ${data.entity != 't' ? html `
                  <ha-list-item
                    graphic="icon"
                    .entity="${data.entity}"
                    @click="${this._handleEntityEditCardClick}"
                  >
                    <div slot="graphic">
                      <ha-icon .icon=${"mdi:pencil"}></ha-icon>
                    </div>
                    ${translateEngine(this._hass, 'entity.entity_card')}
                  </ha-list-item>` : ""
                }
                ${data.entity != 't' ? html `
                  <ha-list-item
                    graphic="icon"
                    .entity="${data.entity}"
                    @click="${this._handleEntityEditPopupClick}"
                  >
                    <div slot="graphic">
                      <ha-icon .icon=${"mdi:pencil-box-multiple"}></ha-icon>
                    </div>
                    ${translateEngine(this._hass, 'entity.popup_card')}
                  </ha-list-item>` : ""
                }
                <ha-list-item
                  graphic="icon"
                  .entity="${data.entity}"
                  @click="${this._handleEntityRemoveFromFavoritesClick}"
                >
                  <div slot="graphic">
                    <ha-icon .icon=${"mdi:tag-heart"}></ha-icon>
                  </div>
                  ${translateEngine(this._hass, 'entity.remove_from_favorites')}
                </ha-list-item>
                ${this._renderEntityAreaVisibilityAction(data.entity)}
            </ha-dropdown>
          </div>
        </ha-card>` : ""}
      </div>
      `;
    }
    _renderFavorites(){
      if(this.favorites.length == 0){
        return html``;
      }
      this.favorites.sort(function (x, y) {
        let a = x.favorite_sort_order,
            b = y.favorite_sort_order;
        return a == b ? 0 : a > b ? 1 : -1;
      });
      return html`
        <div id="favorites" class="mt-4">
          <div class="flex justify-between mb-2">
            <div>
              <h2 class="font-semibold text-lg">
                ${translateEngine(this._hass, 'favorite.title_plural')}
              </h2>
              <span class="text-gray">
                ${translateEngine(this._hass, 'favorite.all_favorites')}
              </span>
            </div>
            <div>
              ${this._hass.user.is_admin ? html`
              <ha-dropdown
                class="ha-icon-overflow-menu-overflow"
                corner="BOTTOM_END"
                absolute
              >
                <ha-icon-button
                  label=${this._hass.localize("ui.common.overflow_menu")}
                  .path=${mdiDotsVertical}
                  slot="trigger"
                ></ha-icon-button>
                  ${this.favoriteEditMode ? html `
                    <ha-list-item
                      graphic="icon"
                      .value=${false}
                      @click=${this._handleFavoriteEditModeClicked}
                    >
                      <div slot="graphic">
                        <ha-svg-icon .path=${mdiCog}></ha-svg-icon>
                      </div>
                      ${translateEngine(this._hass, 'global.disable_edit_mode')}
                    </ha-list-item>` : html `
                    <ha-list-item
                      graphic="icon"
                      .value=${true}
                      @click=${this._handleFavoriteEditModeClicked}
                    >
                      <div slot="graphic">
                        <ha-svg-icon .path=${mdiCog}></ha-svg-icon>
                      </div>
                      ${translateEngine(this._hass, 'global.enable_edit_mode')}
                    </ha-list-item>
                    `
                  }
              </ha-dropdown>
              `: ""}
            </div>
          </div>
          <div class="grid grid-flow-row-dense grid-cols-2 lg-grid-cols-3 gap-4 sortable">
            ${this.favorites.map((i) =>
              html`${this._renderFavoriteViewCard(i)}`
            )}
          </div>
        </div>
        `;
    }

    render() {
      //console.log('render()');
      if(this.data == null || this.data.length === 0 ){
        return html``;
      } else {
        //Clock
        const d = new Date();
        const h = (d.getHours() < 10 ? "0" : "") + d.getHours();
        const m = (d.getMinutes() < 10 ? "0" : "") + d.getMinutes();
        const dateNice = d.toLocaleDateString(this._hass.locale.language, { weekday: 'long', month: 'short', day: 'numeric' });
        const currTimeAmPm = h >= 12 ? `${h - 12}:${m} pm` : `${h}:${m} am`;
        let greeting;

        if(d.getHours() < 12){
          //Morning
          greeting = translateEngine(this._hass,'global.greeting_morning');
        } else if(d.getHours() < 18){
          //Afternoon
          greeting = translateEngine(this._hass,'global.greeting_afternoon');
        } else {
          //Evening
          greeting = translateEngine(this._hass,'global.greeting_evening');
        }

        //Weather
        let weatherEntity, weatherState, weatherIcon, weatherStateTranslated, weatherTemperature;
        if(this.configuration['homepage_header']['weather_entity']){
          weatherEntity = this.configuration['homepage_header']['weather_entity'];
          weatherState = this._hass.states[weatherEntity];
          if(weatherState){
            weatherIcon = WEATHER_ICONS[weatherState.state];

            const lang = this._hass.selectedLanguage || this._hass.language;
            const resources = this._hass.resources && this._hass.resources[lang] ? this._hass.resources[lang] : {};
            weatherStateTranslated = resources["component.weather.entity_component._.state." + weatherState.state]
              || this._hass.localize(`component.weather.entity_component._.state.${weatherState.state}`)
              || weatherState.state;

            weatherTemperature = weatherState.attributes.temperature + this._hass.config.unit_system['temperature'];
          }
        }

        //Alarm
        let alarmEntity, alarmState, alarmStateTranslated, alarmIcon;
        if(this.configuration['homepage_header']['alarm_entity']){
          alarmEntity = this.configuration['homepage_header']['alarm_entity'];
          alarmState = this._hass.states[alarmEntity].state;
          if(alarmState){
            alarmIcon = ALARM_ICONS[alarmState];
            //console.log(alarmIcon);
            alarmStateTranslated = this._hass.localize(`component.alarm_control_panel.state._.${alarmState}`);
          }
        }

        return html`
            <div class="dd-homepage-horizontal-scroll dd-dashboard-style-refresh">
            <div class="dd-homepage-columns flex flex-wrap">
              <div class="w-full ${this.configuration['homepage_header']['v2_mode'] ? "" : "lg-w-1-2 xl-w-1-3"} ${window.location.hash ? (this.configuration['homepage_header']['v2_mode'] ? "hidden" : "hidden lg-block") : ""} p-4">
                <div class="dd-homepage-status mb-2">
                  <div>
                    ${this.configuration['homepage_header']['alarm_entity'] ? html`
                      <div class="area-button py-1 px-2" .entity=${this.configuration['homepage_header']['alarm_entity']} @click=${this._handleMoreInfo}>
                        <ha-icon icon="${alarmIcon}"></ha-icon> ${alarmStateTranslated}
                      </div>`: ""
                    }
                  </div>

                  <div id="weather">
                    ${this.configuration['homepage_header']['weather_entity'] ? html`
                      <div class="area-button py-1 px-2" .entity=${this.configuration['homepage_header']['weather_entity']} @click=${this._handleMoreInfo}>
                        <ha-icon icon="${weatherIcon}"></ha-icon> ${weatherStateTranslated}, ${weatherTemperature}
                      </div>`: ""
                    }
                  </div>

                </div>
                <div class="mb-4 grid grid-cols-1 lg-grid-cols-2">
                  <div>
                    ${this.configuration['homepage_header']['disable_welcome_message'] ? '' : html`<h1 class="font-semibold text-xl">${greeting}, ${this._hass.user.name}</h1>`}
                    ${this.notificationCard}
                  </div>
                  ${this.configuration['homepage_header']['disable_clock'] ? "" : html`
                    <div class="text-right">
                      <div id="clock" class="mb-2 hidden lg-block">
                        <h2 class="font-semibold text-xl">${this.configuration['homepage_header']['am_pm_clock'] ? html`${currTimeAmPm}` : html`${h}:${m}`}</h2>
                        <span class="text-gray capitalize">${dateNice}</span>
                      </div>
                    </div>`
                  }
                </div>

                ${this.badgesCard}

                ${this._renderFavorites()}

                <div id="areas" class="mt-4">
                  <div class="flex justify-between mb-2">
                    <div>
                      <h2 class="font-semibold text-lg capitalize">
                        ${translateEngine(this._hass, 'area.title_plural')}
                      </h2>
                      <span class="text-gray">
                        ${this.data.length} ${translateEngine(this._hass, 'area.title_plural')}
                      </span>
                    </div>
                    <div>
                      <ha-dropdown
                        class="ha-icon-overflow-menu-overflow"
                        corner="BOTTOM_END"
                        absolute
                      >
                        <ha-icon-button
                          label=${this._hass.localize("ui.common.overflow_menu")}
                          .path=${mdiDotsVertical}
                          slot="trigger"
                        ></ha-icon-button>
                          ${this._areaFloorGroupingMode() == 'client' ? html`
                            ${!this.areaDisplayGrouped ? html `
                              <ha-list-item
                                graphic="icon"
                                .value=${true}
                                @click=${this._handleAreaDisplayGroupedClicked}
                              >
                                <div slot="graphic">
                                  <ha-icon .icon=${"mdi:format-list-group"}></ha-icon>
                                </div>
                                ${translateEngine(this._hass, 'area.group_by_floor')}
                              </ha-list-item>` : html `
                              <ha-list-item
                                graphic="icon"
                                .value=${false}
                                @click=${this._handleAreaDisplayGroupedClicked}
                              >
                                <div slot="graphic">
                                <ha-icon .icon=${"mdi:grid"}></ha-icon>
                                </div>
                                ${translateEngine(this._hass, 'area.ungroup_by_floor')}
                              </ha-list-item>
                              `
                            }
                          ` : ""}
                          ${this._hass.user.is_admin ? html`
                            ${!this.areaEditMode ? html `
                              <ha-list-item
                                graphic="icon"
                                .value=${true}
                                @click=${this._handleAreaEditModeClicked}
                              >
                                <div slot="graphic">
                                  <ha-svg-icon .path=${mdiCog}></ha-svg-icon>
                                </div>
                                ${translateEngine(this._hass, 'global.enable_edit_mode')}
                              </ha-list-item>` : html `
                              <ha-list-item
                                graphic="icon"
                                .value=${false}
                                @click=${this._handleAreaEditModeClicked}
                              >
                                <div slot="graphic">
                                  <ha-svg-icon .path=${mdiCog}></ha-svg-icon>
                                </div>
                                ${translateEngine(this._hass, 'global.disable_edit_mode')}
                              </ha-list-item>
                              `
                            }
                          ` : ""}
                      </ha-dropdown>
                    </div>
                  </div>

                  ${this._renderAreaButtons(this.data)}

                  ${this.areaEditMode ? html `
                    ${this.disabledAreas.length ? html`
                      <div class="mb-5">
                        <h3 class="font-semibold capitalize text-gray">${translateEngine(this._hass,'area.disabled')}</h3>
                        <div class="grid grid-flow-row-dense grid-cols-2 lg-grid-cols-3 gap-4">
                        ${this.disabledAreas.map((area) =>
                            html`${this._renderAreaButtonCard(area, 'disabled')}`
                        )}
                        </div>
                      </div>` : ""
                    }
                  `: ""}
                </div>
              </div>
              <div class="w-full ${this.configuration['homepage_header']['v2_mode'] ? "" : "lg-w-1-2 xl-w-2-3"} ${!window.location.hash ? (this.configuration['homepage_header']['v2_mode'] ? "hidden" : "hidden lg-block") : ""} p-4">
                ${this.data.map((i) => this._renderAreaView(i))}
              </div>
            </div>
            </div>
            <div class="sticky z-30 bottom-0 ${!window.location.hash ? "hidden" : ""} ${this.configuration['homepage_header']['v2_mode'] ? "" : "lg-hidden"} text-right">
              <div @click=${this._backButtonClick} class="back-button">
                  <div class="button">
                  <svg xmlns="http://www.w3.org/2000/svg" class="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7" />
                  </svg>
                  </div>
              </div>
            </div>
        `;
      }
    }

    static get styles() {
      return [css`
        :host {
          display: block;
          box-sizing: border-box;
          width: 100%;
          min-width: 0;
          max-width: 100%;
        }
        .dd-overview-grid {
          box-sizing: border-box;
          width: 100%;
          min-width: 0;
          max-width: 100%;
        }
        @media (max-width: 599px) {
          .w-full {
            box-sizing: border-box;
            max-width: 100%;
          }
          .grid.dd-overview-grid > * {
            min-width: 0;
            max-width: 100%;
          }
        }
        .back-button {
          margin-right: 1rem;
          margin-bottom: 3.4rem;
          display: inline-block;
        }
        .back-button .button {
          background-color: var(--secondary-background-color);
          padding: 0.75rem;
          border-radius: 9999px;
          margin-bottom: env(safe-area-inset-bottom);
        }
        .card-actions {
          text-align: right;
        }
        .card-actions-centered {
          display: flex;
          justify-content: space-around;
          padding: 0.25rem 0.5rem;
        }
        .card-actions-multiple {
          display: flex;
          justify-content: space-between;
          padding: 0.25rem 0.5rem;
        }
        .sortable-move {
          cursor: -webkit-grabbing;
          cursor: grab;
          margin: auto 0;
        }
        .area-button .info ha-icon, .ha-icon ha-icon {
          display: inline-block;
          margin: auto;
          --mdc-icon-size: 100% !important;
          --iron-icon-width: 100% !important;
          --iron-icon-height: 100% !important;
        }
        .area-button .info {
          position: absolute;
          top: 0.75rem;
          right: 0.75rem;
          left: 0.75rem;
          bottom: 4.25rem;
          z-index: 3;
          display: flex;
          flex-direction: column;
          flex-wrap: wrap-reverse;
          justify-content: flex-start;
          align-content: flex-start;
          align-items: flex-end;
          height: auto;
          max-height: calc(100% - 5rem);
          gap: 0 0.125rem;
          overflow: hidden;
          pointer-events: none;
        }
        .area-button .info.room-aqi-info {
          bottom: 0.75rem;
          max-height: calc(100% - 1.5rem);
        }
        .room-fan-aqi-pair {
          display: inline-grid;
          grid-template-columns: max-content;
          grid-auto-rows: 1fr;
          align-items: stretch;
          flex: none;
          gap: 0;
        }
        .room-fan-aqi-pair > .info-badge {
          width: 100%;
        }
        .area-button .info .room-aqi-badge {
          justify-content: center;
          min-width: 2.5rem;
          min-height: 1.75rem;
          font-variant-numeric: tabular-nums;
          font-weight: 700;
          flex-shrink: 0;
        }
        .area-button .info br {
          display: none;
        }
        .area-button .sensors {
          display: -webkit-box;
          box-sizing: border-box;
          width: 100%;
          white-space: normal;
          overflow: hidden;
          line-height: 1.18;
          max-height: 2.36em;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
        }
        @media (max-width: 640px) {
          .area-button .sensors {
            font-size: 1rem;
            line-height: 1.15;
            max-height: 2.3em;
          }
        }
        #badges {
          cursor: pointer;
          background: var( --ha-card-background, var(--card-background-color, white) );
          box-shadow: var( --ha-card-box-shadow, 0px 2px 1px -1px rgba(0, 0, 0, 0.2), 0px 1px 1px 0px rgba(0, 0, 0, 0.14), 0px 1px 3px 0px rgba(0, 0, 0, 0.12) );
          color: var(--primary-text-color);
        }
        .area-button {
          position: relative;
          cursor: pointer;
          background: var( --ha-card-background, var(--card-background-color, white) );
          border-radius: var(--ha-card-border-radius, 4px);
          box-shadow: var( --ha-card-box-shadow, 0px 2px 1px -1px rgba(0, 0, 0, 0.2), 0px 1px 1px 0px rgba(0, 0, 0, 0.14), 0px 1px 3px 0px rgba(0, 0, 0, 0.12) );
          color: var(--test-primary-text-color, var(--primary-text-color));
        }
        .info-badge {
          /*background-color: var(--sidebar-icon-color); */
          color: var( --dwains-info-badge-color, var(--primary-text-color) );
          background-color: var(--dwains-info-badge-background, var(--secondary-background-color));
        }
        .area-button .info .toggle-badge,
        .area-button .info .room-device-badge {
          cursor: pointer;
          pointer-events: auto;
        }
        @media (min-width: 1024px) {
          .area-button.current {
            background: transparent;
            z-index: 1;
            position: relative;
          }
          .area-button.current::before {
            content: "";
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            opacity: .12;
            z-index: -1;
            background: var(--sidebar-selected-icon-color);
            border-radius: var(--ha-card-border-radius, 4px);
          }
        }
        /*styling tailwind dwains version*/
        *, ::after, ::before {
          box-sizing: border-box;
        }
        h1,h2,h3 {
          margin: 0;
        }
        h3 {
          font-size: 1em;
        }
        .absolute {
          position: absolute
        }
        .break-words {
          overflow-wrap: break-word;
        }
        .relative {
            position: relative
        }
        .sticky {
            position: -webkit-sticky;
            position: sticky
        }
        .top-0 {
            top: 0px
        }
        .bottom-0 {
            bottom: 0px
        }
        .z-30 {
            z-index: 7;
        }
        .col-span-1 {
            grid-column: span 1 / span 1
        }
        .col-span-2 {
            grid-column: span 2 / span 2
        }
        .row-span-1 {
            grid-row: span 1 / span 1
        }
        .row-span-2 {
            grid-row: span 2 / span 2
        }
        .my-4 {
            margin-top: 1rem;
            margin-bottom: 1rem
        }
        .mx-auto {
          margin-left: auto;
          margin-right: auto
        }
        .mb-2 {
            margin-bottom: 0.5rem
        }
        .mb-4 {
            margin-bottom: 1rem
        }
        .mt-4 {
            margin-top: 1rem
        }
        .mr-0\.5 {
            margin-right: 0.125rem
        }
        .mr-0 {
            margin-right: 0px
        }
        .mb-12 {
            margin-bottom: 3rem
        }
        .mb-5 {
            margin-bottom: 1.25rem
        }
        .mb-16 {
            margin-bottom: 4rem
        }
        .ml-4 {
            margin-left: 1rem
        }
        .block {
            display: block
        }
        .inline-block {
            display: inline-block
        }
        .flex {
            display: flex
        }
        .inline-flex {
            display: inline-flex
        }
        .grid {
            display: grid
        }
        .hidden {
            display: none
        }
        .h-6 {
            height: 1.5rem
        }
        .h-44 {
            height: 11rem
        }
        .h-full {
            height: 100%
        }
        .h-14 {
            height: 3.5rem
        }
        .h-8 {
            height: 2rem
        }
        .w-full {
            width: 100%
        }
        .w-6 {
            width: 1.5rem
        }
        .w-14 {
            width: 3.5rem
        }
        .w-8 {
            width: 2rem
        }
        .w-12 {
          width: 3rem
        }
        .cursor-pointer {
            cursor: pointer
        }
        .grid-flow-row-dense {
            grid-auto-flow: row dense
        }
        .dd-masonry > div > div,
        .dd-masonry > div > div > dd-lazy-card {
            display: block;
            height: 100%;
            min-height: 100%;
        }
        .grid-cols-1 {
            grid-template-columns: repeat(1, minmax(0, 1fr))
        }
        .grid-cols-2 {
            grid-template-columns: repeat(2, minmax(0, 1fr))
        }
        .flex-wrap {
            flex-wrap: wrap
        }
        .content-between {
            align-content: space-between
        }
        .items-center {
            align-items: center
        }
        .justify-between {
            justify-content: space-between
        }
        .dd-homepage-status {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
            align-items: start;
            gap: .5rem;
        }
        .dd-homepage-status > :first-child {
            justify-self: start;
            min-width: 0;
        }
        .dd-homepage-status #weather {
            justify-self: center;
        }
        .dd-homepage-horizontal-scroll {
            max-width: 100%;
            overflow-x: auto;
            -webkit-overflow-scrolling: touch;
            overscroll-behavior-x: contain;
            scrollbar-width: none;
            -ms-overflow-style: none;
        }
        .dd-homepage-horizontal-scroll::-webkit-scrollbar {
            display: none;
            width: 0;
            height: 0;
        }
        .gap-4 {
            gap: 1rem
        }
        .space-y-0.5 > :not([hidden]) ~ :not([hidden]) {
            --tw-space-y-reverse: 0;
            margin-top: calc(0.125rem * calc(1 - var(--tw-space-y-reverse)));
            margin-bottom: calc(0.125rem * var(--tw-space-y-reverse))
        }
        .space-y-0 > :not([hidden]) ~ :not([hidden]) {
            --tw-space-y-reverse: 0;
            margin-top: calc(0px * calc(1 - var(--tw-space-y-reverse)));
            margin-bottom: calc(0px * var(--tw-space-y-reverse))
        }
        .rounded {
            border-radius: 0.25rem
        }
        .rounded-md {
            border-radius: 0.375rem
        }
        .bg-gray-800 {
            --tw-bg-opacity: 1;
            background-color: rgb(31 41 55 / var(--tw-bg-opacity))
        }
        .rounded-lg {
          border-radius: 0.5rem
        }
        .border-2 {
            border-width: 2px
        }
        .border-dashed {
            border-style: dashed
        }
        .border-gray-300 {
            --tw-border-opacity: 1;
            border-color: rgb(209 213 219 / var(--tw-border-opacity))
        }
        .bg-gray-800 {
            --tw-bg-opacity: 1;
            background-color: rgb(31 41 55 / var(--tw-bg-opacity))
        }
        .bg-opacity-50 {
            --tw-bg-opacity: 0.5
        }
        .p-2 {
          padding: 0.5rem;
        }
        .p-4 {
            padding: 1rem
        }
        .p-1 {
            padding: 0.25rem
        }
        .p-3 {
            padding: 0.75rem
        }
        .px-1 {
            padding-left: 0.25rem;
            padding-right: 0.25rem
        }
        .p-12 {
          padding: 3rem
        }
        .py-0\.5 {
            padding-top: 0.125rem;
            padding-bottom: 0.125rem
        }
        .py-0 {
            padding-top: 0px;
            padding-bottom: 0px
        }
        .py-1 {
          padding-top: 0.25rem;
          padding-bottom: 0.25rem
        }
        .px-2 {
          padding-left: 0.5rem;
          padding-right: 0.5rem
        }
        .text-center {
          text-align: center
        }
        .text-right {
            text-align: right
        }
        .text-xl {
            font-size: 1.5rem;
            line-height: 2rem
        }
        .text-lg {
            font-size: 1.125rem;
            line-height: 1.75rem
        }
        .text-sm {
            font-size: 0.875rem;
            line-height: 1.25rem
        }
        .text-xs {
            font-size: 0.75rem;
            line-height: 1rem
        }
        .font-semibold {
            font-weight: 600
        }
        .font-medium {
            font-weight: 500
        }
        .capitalize {
            text-transform: capitalize
        }
        .text-gray {
            color: var(--paper-item-body-secondary-color, var(--secondary-text-color));
        }
        .text-white {
            --tw-text-opacity: 1;
            color: rgb(255 255 255 / var(--tw-text-opacity))
        }
        @media (min-width: 768px) {
            .md-grid-cols-3 {
                grid-template-columns: repeat(3, minmax(0, 1fr))
            }
        }
        @media (min-width: 1024px) {
            .lg-col-span-1 {
                grid-column: span 1 / span 1
            }
            .lg-col-span-3 {
                grid-column: span 3 / span 3
            }
            .lg-col-span-2 {
                grid-column: span 2 / span 2
            }
            .lg-row-span-1 {
                grid-row: span 1 / span 1
            }
            .lg-row-span-3 {
                grid-row: span 3 / span 3
            }
            .lg-row-span-2 {
                grid-row: span 2 / span 2
            }
            .lg-block {
                display: block
            }
            .lg-hidden {
                display: none
            }
            .lg-w-1-2 {
                width: 50%
            }
            .lg-grid-cols-2 {
                grid-template-columns: repeat(2, minmax(0, 1fr))
            }
            .lg-grid-cols-3 {
                grid-template-columns: repeat(3, minmax(0, 1fr))
            }
            .lg-grid-cols-4 {
              grid-template-columns: repeat(4, minmax(0, 1fr))
            }
        }
        @media (min-width: 1536px) {
          .xl-col-span-1 {
              grid-column: span 1 / span 1
          }
          .xl-col-span-4 {
              grid-column: span 4 / span 4
          }
          .xl-col-span-2 {
              grid-column: span 2 / span 2
          }
          .xl-row-span-1 {
              grid-row: span 1 / span 1
          }
          .xl-row-span-4 {
              grid-row: span 4 / span 4
          }
          .xl-row-span-2 {
              grid-row: span 2 / span 2
          }
          .xl-w-1-3 {
              width: 33.333333%
          }
          .xl-w-2-3 {
              width: 66.666667%
          }
          .xl-grid-cols-4 {
              grid-template-columns: repeat(4, minmax(0, 1fr))
          }
          .xl-grid-cols-5 {
            grid-template-columns: repeat(5, minmax(0, 1fr))
          }
      }
        `, subtleHomepageStyles(css), subtleDetailViewStyles(css)]
    }


  }
  defineDwainsElement("homepage-card", HomepageCard);
