/**
 * ArcGIS ESM vendor entry.
 *
 * Built separately into `dist/arcgis.js` and lazily imported by the DSH client
 * half, so the DSH module loader never has to parse a multi-megabyte bundle at
 * startup. Every class below comes from the locally installed @arcgis/core, so
 * the offline assets copied from the exact same package version stay in sync.
 */
export { default as esriConfig } from '@arcgis/core/config.js'
export { default as Map } from '@arcgis/core/Map.js'
export { default as MapView } from '@arcgis/core/views/MapView.js'
export { default as SceneView } from '@arcgis/core/views/SceneView.js'
export { default as GeoJSONLayer } from '@arcgis/core/layers/GeoJSONLayer.js'
export { default as CSVLayer } from '@arcgis/core/layers/CSVLayer.js'
export { default as WebTileLayer } from '@arcgis/core/layers/WebTileLayer.js'
export { default as WMSLayer } from '@arcgis/core/layers/WMSLayer.js'
export { default as WMTSLayer } from '@arcgis/core/layers/WMTSLayer.js'
export { default as IntegratedMesh3DTilesLayer } from '@arcgis/core/layers/IntegratedMesh3DTilesLayer.js'
export { default as MapImageLayer } from '@arcgis/core/layers/MapImageLayer.js'
export { default as TileLayer } from '@arcgis/core/layers/TileLayer.js'
export { default as FeatureLayer } from '@arcgis/core/layers/FeatureLayer.js'
export { default as ImageryLayer } from '@arcgis/core/layers/ImageryLayer.js'
export { default as ImageryTileLayer } from '@arcgis/core/layers/ImageryTileLayer.js'
export { default as SceneLayer } from '@arcgis/core/layers/SceneLayer.js'
export { default as Extent } from '@arcgis/core/geometry/Extent.js'
export { default as TileInfo } from '@arcgis/core/layers/support/TileInfo.js'
export { default as ElevationLayer } from '@arcgis/core/layers/ElevationLayer.js'
export { default as BaseElevationLayer } from '@arcgis/core/layers/BaseElevationLayer.js'
export { default as BaseTileLayer } from '@arcgis/core/layers/BaseTileLayer.js'
export { default as SimpleMarkerSymbol } from '@arcgis/core/symbols/SimpleMarkerSymbol.js'
export { default as SimpleLineSymbol } from '@arcgis/core/symbols/SimpleLineSymbol.js'
export { default as SimpleFillSymbol } from '@arcgis/core/symbols/SimpleFillSymbol.js'
// Labeling: shared by point / line / polygon vector layers.
export { default as LabelClass } from '@arcgis/core/layers/support/LabelClass.js'
export { default as TextSymbol } from '@arcgis/core/symbols/TextSymbol.js'
export { default as LabelSymbol3D } from '@arcgis/core/symbols/LabelSymbol3D.js'
export { default as TextSymbol3DLayer } from '@arcgis/core/symbols/TextSymbol3DLayer.js'
// CIM symbol + preview utilities for the self-authored symbol gallery.
export { default as CIMSymbol } from '@arcgis/core/symbols/CIMSymbol.js'
export * as symbolUtils from '@arcgis/core/symbols/support/symbolUtils.js'
export { default as SimpleRenderer } from '@arcgis/core/renderers/SimpleRenderer.js'
export { default as UniqueValueRenderer } from '@arcgis/core/renderers/UniqueValueRenderer.js'
export { default as ClassBreaksRenderer } from '@arcgis/core/renderers/ClassBreaksRenderer.js'
export { default as Zoom } from '@arcgis/core/widgets/Zoom.js'
export { default as Home } from '@arcgis/core/widgets/Home.js'
export { default as LayerList } from '@arcgis/core/widgets/LayerList.js'
export { default as Expand } from '@arcgis/core/widgets/Expand.js'
export { default as NavigationToggle } from '@arcgis/core/widgets/NavigationToggle.js'
export { default as Compass } from '@arcgis/core/widgets/Compass.js'
