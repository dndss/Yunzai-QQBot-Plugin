"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.UserService = exports.ImageService = exports.MaterialService = exports.GroupService = void 0;
// Core classes
__exportStar(require("./client"), exports);
__exportStar(require("./bot"), exports);
__exportStar(require("./receivers"), exports);
// Type definitions and elements
__exportStar(require("./elements"), exports);
__exportStar(require("./types"), exports);
var group_1 = require("./services/group");
Object.defineProperty(exports, "GroupService", { enumerable: true, get: function () { return group_1.GroupService; } });
var material_1 = require("./services/material");
Object.defineProperty(exports, "MaterialService", { enumerable: true, get: function () { return material_1.MaterialService; } });
var image_1 = require("./services/image");
Object.defineProperty(exports, "ImageService", { enumerable: true, get: function () { return image_1.ImageService; } });
var user_1 = require("./services/user");
Object.defineProperty(exports, "UserService", { enumerable: true, get: function () { return user_1.UserService; } });
__exportStar(require("./constants"), exports);
// Segment utilities
__exportStar(require("./segment"), exports);
// Utility modules
__exportStar(require("./utils"), exports);
// Message system (restructured)
__exportStar(require("./message"), exports);
// Event system
__exportStar(require("./events"), exports);
// Entry classes
__exportStar(require("./entries"), exports);
// Modular components (for advanced usage)
__exportStar(require("./core/auth.js"), exports);
__exportStar(require("./core/connection"), exports);
__exportStar(require("./core/session"), exports);
// Receivers (for advanced usage)
__exportStar(require("./receivers"), exports);
