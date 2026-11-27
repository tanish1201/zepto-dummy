@description('Azure region for the AKS cluster and container registry.')
param location string = resourceGroup().location

@description('Azure Container Registry name must be globally unique and contain only letters and numbers.')
@minLength(5)
@maxLength(50)
param registryName string = 'swiftcart${uniqueString(resourceGroup().id)}'

@description('Virtual machine size for the initial single-node development cluster. Compute charges apply.')
param nodeVmSize string = 'Standard_D2s_v5'

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: registryName
  location: location
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: false
    publicNetworkAccess: 'Enabled'
  }
}

resource cluster 'Microsoft.ContainerService/managedClusters@2024-10-01' = {
  name: 'swiftcart-aks'
  location: location
  sku: {
    name: 'Base'
    tier: 'Free'
  }
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    dnsPrefix: 'swiftcart-${uniqueString(resourceGroup().id)}'
    enableRBAC: true
    agentPoolProfiles: [
      {
        name: 'system'
        count: 1
        vmSize: nodeVmSize
        osType: 'Linux'
        mode: 'System'
        type: 'VirtualMachineScaleSets'
        enableAutoScaling: false
      }
    ]
    networkProfile: {
      networkPlugin: 'azure'
      loadBalancerSku: 'standard'
    }
  }
}

output clusterName string = cluster.name
output registryName string = registry.name
output registryLoginServer string = registry.properties.loginServer
