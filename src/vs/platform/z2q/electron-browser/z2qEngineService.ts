/*---------------------------------------------------------------------------------------------
 *  Copyright (c) z1. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerSharedProcessRemoteService } from '../../ipc/electron-browser/services.js';
import { IZ2qEngineService } from '../common/z2qEngine.js';

registerSharedProcessRemoteService(IZ2qEngineService, 'z2qEngine');
