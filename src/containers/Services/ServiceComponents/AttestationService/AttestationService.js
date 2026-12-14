import React, { Component } from "react"
import { connect } from 'react-redux'
import { setServiceLoading } from "../../../../actions/actionCreators";
import { createAlert } from "../../../../actions/actions/alert/dispatchers/alert";
import { requestServiceStoredData } from "../../../../utils/auth/authBox";
import { ATTESTATION_SERVICE_ID } from "../../../../utils/constants/services";
import { VerusAttestationRender } from "./AttestationService.render";
import { ATTESTATIONS_PROVISIONED } from "../../../../utils/constants/attestations";
import { requestAttestationData } from "../../../../utils/auth/authBox";
import { modifyAttestationDataForUser, removeAttestationKeysForUser, updateAttestationTypeForUser } from "../../../../actions/actions/attestations/dispatchers/attestations";
import { setAttestationData } from "../../../../actions/actions/attestations/creators/attestations";
import { navigateByPath } from "../../../../utils/navigation/navigateByPath";

class AttestationService extends Component {
  constructor(props) {
    super(props);
    this.state = {
      attestations: {},
      deleteModalVisible: false,
      attestationToDelete: null,
    };
    this.props.navigation.setOptions({title: 'Attestations'});
  }

  async getAttestations() {
    this.props.dispatch(setServiceLoading(true, ATTESTATION_SERVICE_ID));

    try {
      const attestationData = await requestAttestationData(ATTESTATIONS_PROVISIONED);
      if (attestationData) {
          
       
        // Add timestamps to attestations that don't have them
        const attestationsWithTimestamps = {};
        const stamped = {};
        let hasUpdates = false;
        
        Object.keys(attestationData).forEach(key => {
          const attestation = attestationData[key];
          if (attestation && typeof attestation === 'object') {
            // Check if attestation already has any timestamp field
            const hasTimestamp = attestation.date || 
                                attestation.timestamp || 
                                attestation.created_at || 
                                attestation.createdAt ||
                                attestation.dateReceived;
            
            if (!hasTimestamp) {
              // Add a timestamp with current date for missing timestamps
              attestationsWithTimestamps[key] = {
                ...attestation,
                dateReceived: new Date().toLocaleString(),
                timestamp: Math.floor(Date.now() / 1000) // Unix timestamp
              };
              stamped[key] = attestationsWithTimestamps[key];
              hasUpdates = true;
            } else {
              attestationsWithTimestamps[key] = attestation;
            }
          } else {
            attestationsWithTimestamps[key] = attestation;
          }
        });
        
        // If we added timestamps, save the updated data back to storage
        if (hasUpdates) {
          try {
            // Into the stored data as it is now: only the stamped entries that are still there
            // change, and a credential accepted since the read stays.
            await updateAttestationTypeForUser(
              this.props.activeAccount.accountHash,
              ATTESTATIONS_PROVISIONED,
              existing => {
                const next = { ...existing };
                for (const key of Object.keys(stamped)) {
                  const current = next[key];
                  // Only an entry that is still there and still has no time: the stored entry
                  // (it may have changed since the read) gets the time.
                  if (current && typeof current === 'object' && !(current.date || current.timestamp ||
                      current.created_at || current.createdAt || current.dateReceived)) {
                    next[key] = {
                      ...current,
                      dateReceived: stamped[key].dateReceived,
                      timestamp: stamped[key].timestamp,
                    };
                  }
                }
                return next;
              }
            );
           // console.log('Added timestamps to attestations missing them');
          } catch (e) {
            console.warn('Failed to save updated attestations with timestamps:', e.message);
          }
        }
        
        this.setState({
          attestations: attestationsWithTimestamps
        });
      } 
    } catch (e) {
      createAlert('Error Loading Attestations', e.message);
    }

    this.props.dispatch(setServiceLoading(false, ATTESTATION_SERVICE_ID));
  }

  componentDidMount() {

    this.getAttestations();
  }

  viewDetails = (attestation) => {
    // The Wallet tab stack also shows Service, but it has no ViewAttestation.
    navigateByPath(this.props.navigation, ['ServicesHome', 'ViewAttestation'], {attestation});
  }

  showDeleteModal = (attestation) => {
    this.setState({
      deleteModalVisible: true,
      attestationToDelete: attestation
    });
  }

  hideDeleteModal = () => {
    this.setState({
      deleteModalVisible: false,
      attestationToDelete: null
    });
  }

  deleteAttestation = async () => {
    const { attestationToDelete } = this.state;
    if (!attestationToDelete) return;

    try {
      this.props.dispatch(setServiceLoading(true, ATTESTATION_SERVICE_ID));
      
      // Get current attestations
      const currentAttestations = { ...this.state.attestations };
     
      // Remove the attestation by finding and removing the matching attestation
      // Since we're dealing with attestation objects, let's use a more reliable method
      let foundKey = null;
      for (const [key, value] of Object.entries(currentAttestations)) {
        if (value === attestationToDelete) {
          foundKey = key;
          break;
        }
      }
      
      if (foundKey) {
        // Remove the key from the stored data, not the list as this screen read it: a credential
        // accepted while the list was open stays.
        const stored = await removeAttestationKeysForUser(
          [foundKey],
          ATTESTATIONS_PROVISIONED,
          this.props.activeAccount.accountHash
        );
        
        // Update local state
        this.setState({
          attestations: stored,
          deleteModalVisible: false,
          attestationToDelete: null
        });
        
        
        // Reload attestations to verify deletion worked
        setTimeout(() => {
          this.getAttestations();
        }, 100);
        
      } else {
        console.log('Could not find attestation to delete - no matching key found');
        createAlert('Error', 'Could not find attestation to delete');
      }
    } catch (e) {
      console.error("Error deleting attestation:", e);
      createAlert('Error Deleting Attestation', e.message);
    } finally {
      this.props.dispatch(setServiceLoading(false, ATTESTATION_SERVICE_ID));
    }
  }

  componentDidUpdate(lastProps) {
  //  if (lastProps.encryptedIds !== this.props.encryptedIds) {
   //   this.getLinkedIds()
   // }
  }

  render() {
    return VerusAttestationRender.call(this);
  }
}

const mapStateToProps = state => {

  return {
    loading: state.services.loading[ATTESTATION_SERVICE_ID],
    attestestationdata: state.attestation,
    activeAccount: state.authentication.activeAccount
  };
};

// The class itself for tests.
export { AttestationService };

export default connect(mapStateToProps)(AttestationService);